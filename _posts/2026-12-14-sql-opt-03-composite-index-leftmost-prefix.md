---
layout: post
title: "SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？"
date: 2026-12-14 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-03-composite-index-leftmost-prefix
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 3
tags: ["SQL", "MySQL", "数据库优化", "联合索引", "最左前缀", "达梦DM8"]
description: "为什么建了联合索引 (a, b, c)，跳着查 b 或 c 就会失效？本文用电话簿排序类比讲透最左前缀法则，逐条验证 6 种 WHERE 组合的 EXPLAIN 表现与优化器重排细节，并对照达梦 DM8 的避坑要点。"
---

上一篇我们把多个常用字段放进同一棵索引树，用覆盖索引把 5,000 笔订单的查询从 600 毫秒压到了 8 毫秒。小王看完举一反三，顺手给千万行订单表建了一棵三列联合索引 `idx_u_s_st (user_id, shop_id, status)`，心想：“这下按用户查、按店铺查、按状态查全都能飞起来了吧？”

结果刚上线就翻了车：按 `user_id` 查只要 3 毫秒；可运营后台直接按 `shop_id = 201` 拉取某家店铺的订单时，页面转圈 3 秒多，一看 `EXPLAIN` 居然退化成了千万行全表扫描！

明明 `shop_id` 就写在联合索引里，数据库为什么视而不见？今天花 6 分钟，用一本**电话簿**的直觉，把 **联合索引** 的排序本质、**最左前缀法则** 以及 6 种 `WHERE` 组合的命中规律一次讲透。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 1 篇**：[SQL 与数据库优化（一）：为什么千万行表查一条数据只要几毫秒？从书本目录看懂 B+ 树与聚簇索引](https://www.coderli.com/sql-opt-01-bplus-tree-and-clustered-index/)
> - **第 2 篇**：[SQL 与数据库优化（二）：什么是回表与覆盖索引？为什么老司机总提醒尽量别写 SELECT *](https://www.coderli.com/sql-opt-02-back-to-table-and-covering-index/)
> - **第 3 篇（本文）**：SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？
> - **第 4 篇（预告）**：SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？
> - **第 5 篇（预告）**：SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门

<!--more-->

## 一、电话簿里的秘密：联合索引底层到底怎么排队？

先把今天两个核心概念翻成大白话：

- **联合索引（Composite Index，又称复合索引）**：把表里多个字段按固定顺序拼在一起，共同建成的**同一棵** B+ 树目录（MySQL 8.0 单棵联合索引最多支持 16 列）。
- **最左前缀法则（Leftmost Prefix Rule）**：使用联合索引 `(a, b, c)` 查询时，必须从最左边的第 1 列 `a` 起步，像踩台阶一样连续往右匹配；一旦跳过前面的列，后续列就无法直接走 B+ 树定位。

为什么偏偏要“从最左起步、还不能跳着查”？这不是数据库在刁难你，而是**排序的物理规律决定的**。想象手里有一本按 **「姓氏 → 名字 → 手机号」**（对应 `(a, b, c)`）排序的纸质电话簿：整本书先按**姓氏（a）**从前到后排好序；只有在**姓氏完全相同**的区块里，才按**名字（b）**排序；只有在**姓氏和名字都完全相同**的几行里，才按**手机号（c）**排序。

放到订单表的联合索引 `(user_id, shop_id, status)` 里，B+ 树底层的叶子节点就是这样排队的：

```text
# 联合索引 (user_id, shop_id, status) 叶子节点排序示意
(1001, 201, 0) → (1001, 201, 1) → (1001, 305, 1) → (1002, 108, 0) → (1002, 201, 1) → (1003, 201, 2)
  ▲ user_id 全局有序（1001 → 1002 → 1003），可直接二分定位
         ▲ shop_id 全局无序（201 → 305 → 108 → 201），只在同一个 user_id 内部有序
              ▲ status 只在 (user_id, shop_id) 同时固定时才有序
```

对着这排数据，为什么跳着查会失效瞬间秒懂：

- **找“姓张的人”（只查 `user_id = 1001`）**：第 1 列全局有序，直接定位“张”区块，飞快。
- **找“姓张且叫三”（查 `user_id = 1001 AND shop_id = 201`）**：先定 `1001`，块内 `shop_id` 有序，接着精准定位 `201`，飞快。
- **找“不限姓氏、只要叫三”（跳过 `user_id` 只查 `shop_id = 201`）**：`201` 散落在 `1001`、`1002`、`1003` 下面，**放眼全表彻底无序**，B+ 树没法二分跳转，只能从第一页翻到最后一页——直接退化为全表扫描。
- **找“姓张且尾号为 1”（查 `user_id = 1001 AND status = 1`，跳过中间的 `shop_id`）**：定位到 `1001` 区块没问题，但块内是按 `shop_id` 排的，`status` 并不连续，**索引在 `shop_id` 处断层**，只能先用 `user_id` 缩小范围，再对命中记录逐条比对 `status`。

一句话抓本质：**联合索引只建了一棵树，全局有序的只有第 1 列；后面每一列的有序性，都牢牢依赖前面所有列先固定下来。**

---

## 二、两个常见误区：写反 `AND` 顺序会失效吗？MySQL 8.0 有例外吗？

### 1. `WHERE` 里的 `AND` 顺序写反了，索引会失效吗？

**不会！** 哪怕写成 `WHERE status = 1 AND shop_id = 201 AND user_id = 10086`，在真正去读表之前，MySQL 的 **查询优化器（Query Optimizer，负责分析 SQL 并挑出最省力查法路线图的“军师”）** 会自动把 `AND` 连接的等值条件重排，对齐成 `(user_id, shop_id, status)` 的顺序。**决定能否命中索引的是“条件里有没有最左列”，而不是你在 SQL 文本里把谁写在前面。**（为方便团队阅读，平时仍建议按索引顺序书写。）

### 2. 跳过最左列查，为何 MySQL 8.0 有时仍显示走了索引？

实操时若跳过 `user_id` 却看到 `EXPLAIN` 的 `key` 不为空，别怀疑最左前缀法则失效了，通常是触发了两种特殊机制：

1. **全索引扫描（`type = index`）**：如果 `SELECT` 只查索引里已有的列，扫描较瘦的索引树比扫描整张宽表省磁盘 I/O，优化器会把整棵索引树从头扫到尾——这仍是全扫，远不如精准定位快。
2. **跳跃扫描（Skip Scan）**：MySQL 8.0.13 起默认开启 `optimizer_switch` 里的 `skip_scan=on`。当查询是**单表覆盖查询（不回表、无 `GROUP BY`/`DISTINCT`）**且**被跳过的最左列去重值极少**（如性别只有男、女 2 个值）时，优化器会拆成多个子范围分别定位（`Extra` 出现 `Using index for skip scan`）。但只要写 `SELECT *` 或最左列是 `user_id` 这类百万级高基数列，它根本不会触发，**切勿指望它兜底错误的索引顺序**。

---

## 三、建联合索引怎么排先后？3 条落地铁律

1. **最高频等值列放最左，一棵顶三棵**：一棵 `(user_id, shop_id, status)` 天然同时服务 `(user_id)`、`(user_id, shop_id)`、`(user_id, shop_id, status)` 三类查询，**千万别再额外建单列 `idx_user_id` 造成冗余索引，白白拖慢写入**。
2. **查询频率相近时，区分度高的放左边**：**区分度（大白话就是字段去重后的值有多分散）**越高，第一刀过滤掉的无关数据越多；百万级不同值的 `user_id` 放前面，远比只有 3 个枚举值的 `status` 放前面高效。
3. **等值列在前，范围列在后**：`=`、`IN` 能把当前列的值钉死，保住右侧列继续有序；而 `>`、`<`、`BETWEEN` 范围条件会让右侧列重新变乱、发生定位截断（下一篇专门拆解）。

---

## 四、SQL 实战闭环：6 种 `WHERE` 组合与 `EXPLAIN` 实测对照

沿用千万行订单表（MySQL 8.0 / InnoDB），下面用 `EXPLAIN` 里的 **`key_len`（实际使用的索引键字节长度，堪称检验联合索引到底吃进前几列的“尺子”）** 逐条验证 6 种写法。

本例 3 列全部设为 `NOT NULL`（若允许 `NULL`，每列会额外多占 1 字节空值标记），键宽算得明明白白：`user_id`（`BIGINT`）占 **8 字节**、`shop_id`（`INT`）占 **4 字节**、`status`（`TINYINT`）占 **1 字节**。

```sql
-- 1. 建表：三列联合索引 (user_id, shop_id, status)，总键长 8+4+1 = 13 字节
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    order_no VARCHAR(32) NOT NULL COMMENT '订单号',
    user_id BIGINT UNSIGNED NOT NULL COMMENT '用户ID（8字节，高频高区分度）',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID（4字节）',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付 2已完成（1字节）',
    amount DECIMAL(10, 2) NOT NULL COMMENT '金额（不在索引内，排除覆盖干扰）',
    PRIMARY KEY (id),                               -- 聚簇索引
    KEY idx_u_s_st (user_id, shop_id, status)       -- 三列联合索引
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电商订单表（1000万行）';

-- 组合1（a）：命中第1列，key_len = 8
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086;
-- 组合2（a+b）：命中前2列，key_len = 8 + 4 = 12
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086 AND shop_id = 201;
-- 组合3（a+b+c）：3列全中，key_len = 8 + 4 + 1 = 13
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086 AND shop_id = 201 AND status = 1;
-- 组合4（a+c，跳b）：断层！仅 user_id 参与定位（key_len = 8），status 后续过滤
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086 AND status = 1;
-- 组合5（b+c，缺a）：缺少最左列，索引失效，退化为全表扫描（ALL）
EXPLAIN SELECT * FROM t_order WHERE shop_id = 201 AND status = 1;
-- 组合6（c+b+a，AND乱序）：优化器重排条件顺序，依然3列全中（key_len = 13）
EXPLAIN SELECT * FROM t_order WHERE status = 1 AND shop_id = 201 AND user_id = 10086;
```

6 条查询的 `EXPLAIN` 核心列实测对照如下：

```text
-- MySQL 8.0 EXPLAIN 对照（idx_u_s_st 键长：8 / 12 / 13 字节）
组合与条件            | type | key        | key_len | Extra                 | 结论
----------------------|------|------------|---------|-----------------------|----------------
1. WHERE a            | ref  | idx_u_s_st | 8       | NULL                  | 命中a（1列）
2. WHERE a AND b      | ref  | idx_u_s_st | 12      | NULL                  | 命中a、b（2列）
3. WHERE a AND b AND c| ref  | idx_u_s_st | 13      | NULL                  | 3列全中，最优
4. WHERE a AND c(跳b) | ref  | idx_u_s_st | 8       | Using index condition | 断层！仅a定位
5. WHERE b AND c(缺a) | ALL  | NULL       | NULL    | Using where           | 失效，全表扫
6. WHERE c AND b AND a| ref  | idx_u_s_st | 13      | NULL                  | 重排后3列全中
```

细看组合 4 就格外踏实：如果 `status` 也参与了 B+ 树定位，`key_len` 应该是 `8 + 1 = 9`，实际却停留在 `8`，铁证如山地说明索引在 `shop_id` 处已经断层，后面的 `status = 1` 只是拿到该用户的索引项后再顺手过滤（正是 `Using index condition`，下篇详讲）。

回头解决开头小王的慢 SQL：运营后台按店铺查单（组合 5）因为缺少最左列 `user_id` 才退化为全表扫描。既然这是独立高频业务，直接补建 `idx_shop_status (shop_id, status)`，组合 5 立刻从 `type = ALL` 变为 `type = ref`，耗时从 3 秒多直降几毫秒，彻底闭环！

---

## 五、信创对照：达梦 DM8 的异同与避坑

在信创国产化切换到 **达梦数据库 DM8** 时，复合索引底层同样是按列顺序组织的 B+ 树，因此**最左前缀法则完全一致**，但在判读方式与默认参数上有两个极易踩坑的差异：

1. **判读命中几列不看 `key_len`，直接看 `#SSEK2` 的 `scan_range`**：达梦树状执行计划没有 `key_len` 列，而是把每个索引列的定位区间直接印在 **`#SSEK2`**（二级索引范围定位）后的 **`scan_range`** 里——只命中第 1 列显示 `[(10086,min,min),(10086,max,max))`，命中前 2 列变成 `[(10086,201,min),(10086,201,max))`，3 列全中则是 `[(10086,201,1),(10086,201,1)]`。如果跳过最左列查整行，计划会直接退化为 **`#CSCN2`**（全表扫描）+ **`#SLCT2`**（过滤）；若是覆盖查询，则可能退化为 **`#SSCN`**（二级索引全扫）。
2. **避坑：达梦复合索引跳跃扫描（`USE_INDEX_SKIP_SCAN`）默认关闭**：不同于 MySQL 8.0 默认开启 `skip_scan=on`，达梦 DM8 官方参数 **`USE_INDEX_SKIP_SCAN` 缺省值为 `0`（关闭）**，只有改为 `1`（按代价评估，并受 `INDEX_SKIP_SCAN_RATE` 默认 `0.002500` 约束，即前导列去重占比高于 0.25% 便放弃）或 `2`（强制）时，缺少前导列的等值查询才可能触发跳跃扫描（计划出现 **`CONSTC`** 操作符）。从 MySQL 迁入达梦后，切勿指望跳跃扫描兜底，高频独立条件务必补齐最左索引。

```sql
-- 1. 达梦 DM8：检查复合索引跳跃扫描开关与阈值（默认 0=关闭，阈值 0.002500）
SELECT PARA_NAME, PARA_VALUE
FROM V$DM_INI
WHERE PARA_NAME IN ('USE_INDEX_SKIP_SCAN', 'INDEX_SKIP_SCAN_RATE');

-- 2. 命中前两列：#SSEK2 的 scan_range 显示 [(10086,201,min),(10086,201,max))
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086 AND shop_id = 201;

-- 3. 跳过最左列 user_id：默认关闭跳跃扫描，退化为 #CSCN2 全表扫描 + #SLCT2
EXPLAIN SELECT * FROM t_order WHERE shop_id = 201 AND status = 1;
```

---

## 六、今日速记口诀与下篇预告

把今天最左前缀的核心心法浓缩成 4 句口诀，写 SQL 和评审建表时随时套用：

1. **带头不能丢，中间不能断**：联合索引 `(a, b, c)` 像按姓、名、号排的电话簿，缺最左列 `a` 直接失效，跳中间列 `b` 会在 `b` 处断层。
2. **`AND` 顺序可乱写，实测盯 `key_len`**：优化器会自动重排 `AND` 等值条件，到底吃进了前几列，拿 `key_len` 字节数一量便知。
3. **高频高区分放最左，等值在前范围在后**：让一棵 `(a, b, c)` 顶多棵用，少建冗余单列索引拖慢写入。
4. **达梦直读 `scan_range`，莫赌跳跃扫描**：DM8 看 `#SSEK2` 区间即可辨明命中列数，且 `USE_INDEX_SKIP_SCAN` 默认关闭，高频独立条件应显式建索引。

> 👉 **下篇预告**：今天 6 个例子全是等值条件（`=`）。可如果中间列变成范围查询——比如 `WHERE user_id = 10086 AND shop_id > 200 AND status = 1`，最右侧的 `status` 为什么也会被截断？MySQL 又是如何靠刚才 `EXPLAIN` 里一闪而过的 **索引下推（ICP，`Using index condition`）** 帮我们少跑冤枉路、大幅减少回表的？下一篇 **《SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？》**，带你继续通关！
