---
layout: post
title: "SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）"
date: 2026-12-17 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-06-eight-index-invalidation-traps
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 6
tags: ["SQL", "MySQL", "数据库优化", "索引失效", "慢查询", "达梦DM8"]
description: "明明建了索引，EXPLAIN 却满屏 type=ALL？本文把函数运算、隐式转换、左模糊 LIKE、OR、负向条件、字符集不一致等 8 大线上高频索引失效陷阱一次拆透，附改写对照与达梦 DM8 避坑。"
---

学会用 `EXPLAIN` 拍“X 光片”后，小王兴冲冲地巡检线上慢 SQL，结果当场愣住：订单表的 `create_time`、`phone`、`order_no` 明明全建了索引，好几条业务查询一跑 `EXPLAIN`，居然清一色是 **`type = ALL`、`key = NULL`**！

为什么“建了索引却用不上”？先把底层总开关记住：**B+ 树索引之所以快，全靠它提前把索引列的“原始值”排好了序**。写 SQL 时只要踩中两条红线之一——要么**动了索引列本身，破坏原有顺序**，要么**筛选方式让优化器算出来“回表比直接扫全表还慢”**——索引就会当场罢工。

今天花 6 分钟，把线上踩得最多的 **8 大索引失效写法陷阱** 按成因分 3 组一次摆清，每条都给可直接抄作业的改写方案。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 4 篇**：[SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？](https://www.coderli.com/sql-opt-04-index-condition-pushdown-range/)
> - **第 5 篇**：[SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门](https://www.coderli.com/sql-opt-05-explain-execution-plan-guide/)
> - **第 6 篇（本文）**：SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）
> - **第 7 篇（预告）**：SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序
> - **第 8 篇（预告）**：SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战

<!--more-->

## 一、第一组陷阱：动了索引列本身（破坏有序性）

这一组最冤枉——列明明在 `WHERE` 里，却因被加工了一道，B+ 树彻底认不出来了。

### 陷阱 1：在索引列上套函数

查今天下的订单，很多人顺手写 `WHERE DATE(create_time) = '2026-12-17'`。可 B+ 树按 `create_time` 原始时间排序，而不是按 `DATE()` 截断结果排序；数据库只能把千万行逐个掏出来算一遍函数，索引直接失效。

- **改写**：改成**左闭右开区间** `create_time >= '2026-12-17 00:00:00' AND create_time < '2026-12-18 00:00:00'`；表达式实在改不掉时，**MySQL 8.0.13+** 支持**函数索引（Functional Index，大白话就是提前把表达式结果存进索引树）**，注意须套双层括号：`ADD INDEX idx_cdate ((DATE(create_time)))`。

### 陷阱 2：在索引列上做四则运算

比如查加价后满 500 元的订单：`WHERE amount + 100 = 500`。索引树存的是 `amount` 而非 `amount + 100`，数据库无法拿 `500` 直接二分定位。

- **改写**：**保持索引列“纯净”留在等号左侧**，运算移到右侧常量：`WHERE amount = 500 - 100`（优化器会先常量折叠成 `400` 再查树）。

### 陷阱 3：字符串索引列不加引号，触发隐式类型转换

`phone` 是 `VARCHAR(20)`，代码却传了数字：`WHERE phone = 13800138000`。

这会触发 **隐式类型转换（Implicit Type Conversion，大白话就是两边类型不一致时，数据库偷偷做类型强转）**。依据 MySQL 8.0 官方规则，**字符串与数字比较时，双方统一转为浮点数**——等价于给索引列偷偷套了函数 `CAST(phone AS DOUBLE) = 13800138000`！因为 `'138'`、`'0138'`、`'138a'` 转数字都能匹配，B+ 树无法定位，瞬间全表扫描。

> 💡 **反过来呢？** 若 `shop_id` 是 `INT` 列而写了 `WHERE shop_id = '201'`，被转换的是右侧常量 `'201'`，索引列没动，仍能走索引。但规范上务必做到**参数类型与列类型严格一致**。

---

## 二、第二组陷阱：查询姿势不对（圈不出紧凑区间）

### 陷阱 4：`LIKE` 通配符 `%` 放开头

像 `WHERE phone LIKE '%9527'` 或 `'%VIP%'`，好比在按姓氏排序的电话簿里“找名字以‘明’结尾的人”——开头不确定，目录完全没法翻，只能逐行硬扫。

- **改写**：尽量改前缀匹配 `LIKE '13800%'`（走 `range`）；强需求后缀查（如手机尾号），可用倒序存储列或 MySQL 8.0 函数索引 `((REVERSE(phone)))` 配 `REVERSE(phone) LIKE '7259%'`；任意子串搜索则上 `FULLTEXT` 全文索引或 Elasticsearch。

### 陷阱 5：`OR` 混杂了无索引列

写成 `WHERE phone = '13800138000' OR remark = '加急'`（`remark` 无索引）。哪怕 1 毫秒找完 `phone`，为了找齐 `remark = '加急'` 仍得全表扫一遍，优化器干脆直接 `ALL` 顺带把两边一起判掉。

- **纠偏与改写**：并非见 `OR` 必失效！若 `OR` 两边**各自有索引**，MySQL 8.0 可能触发 **`index_merge`（索引合并，分别扫树再合并结果）**。遇到混杂无索引列，给另一列补合适索引，或拆成 `UNION ALL` 分别走索引（同列多值直接改 `IN (...)`）。

### 陷阱 6：负向条件 `!=`、`<>`、`NOT IN`

这并非语法规定“必失效”，而是 **CBO（Cost-Based Optimizer，基于代价的优化器，大白话就是数据库里专算“怎么查最省 I/O”的精算师）** 算账的结果：若 `status != 3` 要返回全表 98% 的行，二级索引随机回表 980 万次远不如顺序扫全表快，精算师便会弃用索引；仅当命中占比极小或命中覆盖索引时，才可能走 `range` 或 `index`。

- **改写**：优先改成**正向枚举**（如 `status IN (0, 1, 2)`），或叠加时间等高区分度条件压小扫描范围。

---

## 三、第三组陷阱：隐蔽暗坑（看着合规，却偷偷全扫）

### 陷阱 7：联表字段字符集或排序规则不一致

老表用 `utf8mb3`（旧 `utf8`），新表用 `utf8mb4`，两表按 `order_no` 关联。因 `utf8mb4` 是 `utf8mb3` 的超集，MySQL 会把 **`utf8mb3` 一侧隐式转为 `utf8mb4`**——若被转换的恰好是被驱动表关联列，等于给索引列套了 `CONVERT(...)`，联表瞬间退化全扫！此外，MySQL 5.7 默认 `utf8mb4_general_ci` 而 8.0 默认 `utf8mb4_0900_ai_ci`，混联还会触发排序规则冲突或索引失效。

- **改写**：全库统一表与字段的字符集和排序规则（推荐统一 `utf8mb4` 与一致的 `COLLATE`）。

### 陷阱 8：命中占比过高，优化器主动弃用（附 `IS NULL` 纠偏）

即便写法全合规，只要条件命中比例过高（经验上约占整表 **20%–30%** 以上且需回表），CBO 仍会弃用索引，出现上一篇讲过的 **`possible_keys` 有值、`key = NULL`、`type = ALL`**，如只按低区分度状态查大占比数据，或对几乎非空的列写 `pay_time IS NOT NULL`。

> 💡 **破除谣言**：MySQL 8.0 官方明确支持 **`IS NULL` 走索引**（常见 `type = ref`），前提是 `NULL` 占比较少；真正易退化全扫的是命中一大片的 `IS NOT NULL`！

---

## 四、速查对照表 + SQL 与 `EXPLAIN` 实测闭环

| 陷阱 | 常见失效写法（踩坑） | 推荐优化改写（抄作业） |
| --- | --- | --- |
| 1. 索引列套函数 | `DATE(create_time) = '2026-12-17'` | `create_time >= '2026-12-17 00:00:00' AND create_time < '2026-12-18 00:00:00'` |
| 2. 索引列做运算 | `amount + 100 = 500` | `amount = 500 - 100`（移项到右侧） |
| 3. 隐式类型转换 | `phone = 13800138000`（`VARCHAR`） | `phone = '13800138000'`（补齐引号） |
| 4. `LIKE` 左模糊 | `phone LIKE '%9527'` | `phone LIKE '13800%'` 或倒序索引 |
| 5. `OR` 混无索引列 | `phone = '...' OR remark = '加急'` | 补索引或改写 `UNION ALL` |
| 6. 负向筛选 | `status != 3` / `NOT IN (3)` | 改正向枚举 `status IN (0, 1, 2)` |
| 7. 字符集不一致 | `utf8mb3` 联 `utf8mb4` | 统一两表 `CHARSET` 与 `COLLATE` |
| 8. 命中占比过高 | `pay_time IS NOT NULL`（占 90%） | 叠时间范围缩窄，或用覆盖索引 |

下面在千万行订单表 `t_order` 上，挑 4 个最高频陷阱做改写前后对照：

```sql
-- 1. 建表：为手机号、下单时间、金额建好普通二级索引
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    phone VARCHAR(20) NOT NULL COMMENT '下单手机号（字符串类型）',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    remark VARCHAR(128) NOT NULL DEFAULT '' COMMENT '备注（无索引）',
    PRIMARY KEY (id),
    KEY idx_phone (phone),
    KEY idx_ctime (create_time),
    KEY idx_amount (amount)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='电商订单表（1000万行）';

-- 2. 反例：套函数、做运算、漏引号、OR混无索引列，全部触发 type=ALL
EXPLAIN SELECT id, phone FROM t_order WHERE DATE(create_time) = '2026-12-17';
EXPLAIN SELECT id, phone FROM t_order WHERE amount + 100 = 500;
EXPLAIN SELECT id, phone FROM t_order WHERE phone = 13800138000;
EXPLAIN SELECT id, phone FROM t_order WHERE phone = '13800138000' OR remark = '加急';

-- 3. 改写闭环：保持索引列纯净，瞬间重回 range / ref
EXPLAIN SELECT id, phone FROM t_order
WHERE create_time >= '2026-12-17 00:00:00' AND create_time < '2026-12-18 00:00:00'; -- 范围扫描
EXPLAIN SELECT id, phone FROM t_order WHERE amount = 500 - 100;                      -- 右侧常量计算
EXPLAIN SELECT id, phone FROM t_order WHERE phone = '13800138000';                   -- 走覆盖索引
```

核心 `EXPLAIN` 对照一目了然：

```text
-- MySQL 8.0 EXPLAIN 改写前后对照（1000 万行）
场景             | type  | key        | rows     | Extra
-----------------|-------|------------|----------|------------------------
踩坑1 DATE(列)   | ALL   | NULL       | 10000000 | Using where（全表扫描）
优化1 区间范围   | range | idx_ctime  | 32000    | Using index condition
踩坑2 amount+100 | ALL   | NULL       | 10000000 | Using where（全表扫描）
优化2 右侧计算   | ref   | idx_amount | 420      | NULL
踩坑3 phone=数字 | ALL   | NULL       | 10000000 | Using where（隐式强转）
优化3 补齐引号   | ref   | idx_phone  | 3        | Using index（0 回表）
```

仅仅补上引号、改写时间区间，扫描行数就从 **1,000 万**暴降到个位数，耗时从秒级拉回毫秒级！

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8** 后，上述 8 条陷阱同样会让计划退化为 **`#CSCN2`（全表扫描）**，但有 3 个极易栽跟头的差异点务必牢记：

1. **隐式类型转换不止变慢，还会直接报错中断**：MySQL 中 `VARCHAR` 列漏引号写 `phone = 13800138000` 只会静默全扫（混有 `'abc'` 也会被硬转成 `0`）；而在 **达梦 DM8** 中，字符列与数字比较同样优先转数字，不仅索引失效，**只要表里任意一行混有字母或下划线，达梦会直接抛出 `[-6111]: 字符串转换出错` 或 `[-6128]: 无效的数字` 报错**，迁移生产极易当场炸接口！
2. **原生函数索引 + `LIKE_OPT_FLAG` 巧解后缀 `LIKE`**：达梦原生支持单层括号函数索引（不支持 `SYSDATE`、`RAND` 等不确定函数）。更省心的是，动态会话级参数 **`LIKE_OPT_FLAG`**（缺省 **`127`**，含位值 `1`）能自动识别 **`REVERSE()` 函数索引**——建好倒序函数索引后，业务 SQL 原样写 `LIKE '%9527'` 也能自动转走 `#SSEK2`！
3. **默认大小写敏感引发的 `UPPER()` 坑**：达梦建库参数 `CASE_SENSITIVE` 默认 **`Y`**（初始化后不可改），字符串比较严格区分大小写；随手套 `UPPER(order_no)` 会直接让普通索引失效，需改建 `UPPER()` 函数索引或在初始化前评估 `CASE_SENSITIVE=N`。

```sql
-- 1. 达梦 DM8：核实 LIKE_OPT_FLAG（缺省 127，含位值 1 即可配合 REVERSE 函数索引优化左模糊）
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI WHERE PARA_NAME = 'LIKE_OPT_FLAG';

-- 2. 为手机尾号建 REVERSE 函数索引（单层括号，注意仅限确定性函数）
CREATE INDEX idx_rev_phone ON t_order(REVERSE(phone));

-- 3. 保持后缀模糊写法，达梦优化器可自动走 idx_rev_phone（计划由 CSCN2 变为 SSEK2）
EXPLAIN SELECT id, phone FROM t_order WHERE phone LIKE '%9527';
```

---

## 六、今日速记口诀与下篇预告

把 8 大索引失效避坑心法压成 4 句口诀，写完 SQL 默念一遍再提交：

1. **索引列要保持“干净”**：不套函数、不算加减、字符必加引号、联表编码对齐，绝不逼数据库做隐式加工。
2. **模糊匹配别丢开头**：`LIKE` 尽量右模糊；`OR` 莫混无索引列，跨列拆 `UNION ALL`。
3. **负向筛选多算成本**：`!=`、`NOT IN`、`IS NOT NULL` 易因命中占比过高被优化器弃用，优先改正向枚举。
4. **达梦防隐式报错，巧用函数索引**：`VARCHAR` 漏引号在 DM8 会直接抛 `-6111`/`-6128`；左模糊与 `UPPER()` 善用原生函数索引配 `LIKE_OPT_FLAG`。

> 👉 **下篇预告**：解决了 `WHERE` 里的 8 个大坑，查询条件总算稳稳走上索引了。可一加上 `ORDER BY create_time DESC`，`EXPLAIN` 里的红灯 **`Using filesort`** 怎么又亮了？下一篇 **《SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序》**，带你把排序提速的底层逻辑彻底吃透！
