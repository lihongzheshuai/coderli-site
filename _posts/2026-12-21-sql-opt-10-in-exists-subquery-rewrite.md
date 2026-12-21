---
layout: post
title: "SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？"
date: 2026-12-21 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-10-in-exists-subquery-rewrite
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 10
tags: ["SQL", "MySQL", "数据库优化", "子查询", "EXISTS", "达梦DM8"]
description: "同样查下过单的用户，为什么有人写子查询只要 15 毫秒，有人却跑出 8 秒？本文用两层 for 循环讲透小表驱动大表、MySQL 8.0/8.4 半连接真相、NOT IN 空值雷与相关子查询改写，附达梦 DM8 对照。"
---

业务需求很简单：“把今天下过单的 VIP 用户捞出来”，或“找出金额高于该用户历史平均客单价的高价值订单”。开发随手写了条子查询，测试库秒出，一上生产直接跑了 8 秒，慢日志瞬间报警！

用“查词典”一秒看懂原因：手里有 **50 个生词**，要核对一本 **100 万词条的大词典**里有没有它们。聪明人肯定**拿着 50 个生词，按目录查 50 次词典**就完工；绝不会**把 100 万词条从头翻到尾，每翻一条就去 50 个生词里对一遍**——数据库多表关联的黄金铁律 **“小表驱动大表”**，讲的正是这个道理。

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，吃透驱动表直觉、`IN` 与 `EXISTS` 的现代真相、`NOT IN` 隐形大坑，以及相关子查询的高效改写套路。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 8 篇**：[SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战](https://www.coderli.com/sql-opt-08-group-by-and-count-optimization/)
> - **第 9 篇**：[SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法](https://www.coderli.com/sql-opt-09-deep-pagination-optimization/)
> - **第 10 篇（本文）**：SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？
> - **第 11 篇（预告）**：SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍
> - **第 12 篇（预告）**：SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则

<!--more-->

## 一、两层 `for` 循环看懂“小表驱动大表”

数据库做两表匹配，最基础的思路就像代码里的**两层嵌套 `for` 循环**：
- **驱动表（外层循环）**：先被扫描、一行行往外“吐数据”的表；
- **被驱动表（内层循环）**：外层每吐出 1 行，就去里面按条件找匹配的表。

假设 `t_user` 筛选后剩 **200 行**，`t_order` 有 **100 万行**，两表连接列 `user_id` 均有索引，对比两种顺序：

```text
-- 方式 A：小表驱动大表（外层循环 200 次 × 查 100 万行 B+ 树索引）
for (u in 200 个用户) { 在 100 万行订单索引中定位 1 次（树高约 3~4 层） }
=> 总开销 ≈ 200 次索引查询（毫秒级！）

-- 方式 B：大表驱动小表（外层循环 100 万次 × 查 200 行索引）
for (o in 100 万条订单) { 在 200 行用户索引中定位 1 次 }
=> 总开销 ≈ 100 万次索引查询 + 扫大表（秒级！）
```

哪怕内层都走索引，**外层循环次数差了 5,000 倍**，耗时立刻拉开数量级！实战中必须牢记 **2 个前提**：

1. **“小表”看过滤后的结果集，不看总行数**：哪怕 `t_order` 总计 500 万行，但加上“今天下单”后只剩 300 条，而 `t_user` 有 5 万活跃用户，此时 **`t_order` 才是小表**，应由 300 条订单驱动 5 万用户！
2. **被驱动表的连接列必须有索引**：否则外层每循环一次就要扫内表（注：MySQL 8.0.18+ 与 8.4 在无索引等值关联时已改用 **Hash Join** 替代旧版块嵌套循环，下篇专门拆解）。

---

## 二、`IN` 和 `EXISTS` 谁更快？破除 5.7 老教条

很多老面试题背诵着顺口溜：“外表大、内表小用 `IN`；外表小、内表大用 `EXISTS`”。**注意：那是早期 MySQL 5.7 及之前版本的历史行为（当年 `EXISTS` 很难被展开优化），在当前在役的 MySQL 8.0 / 8.4 LTS 上早已过时！**

从 **MySQL 8.0.16 起（8.4 LTS 延续）**，官方把 **`IN` 和等价的 `EXISTS` 彻底拉齐**：只要是顶层 `WHERE` 里常见的等值子查询，优化器都会自动触发 **Semijoin（半连接，大白话就是“只关心对面有没有匹配，找到第一条就停手、绝不让主表行翻倍”的特殊连接）**。

MySQL 8.0 / 8.4 的 `optimizer_switch` 默认开启 `semijoin=on`、`materialization=on`、`firstmatch=on` 等策略。无论写 `IN` 还是 `EXISTS`，优化器都会按成本**自动选过滤后更小的一边做驱动**：
- **物化（`Materialization`）**：子查询结果集很小时，先算出来去重放进临时表 `<subquery2>`，再拿它驱动主表；
- **首次匹配短路（`FirstMatch`）**：外表结果集很小时，拿外表查内表索引，命中第 1 条记录立刻返回，跳过其余几百条匹配。

> ⚠️ **真正致命的雷区：`NOT IN` 的双重深坑！**
> 1. **逻辑坑（直接丢光数据）**：SQL 采用三值逻辑（真、假、未知）。若子查询结果混进 **1 个 `NULL`**，`id NOT IN (1, 2, NULL)` 等价于 `id != 1 AND id != 2 AND id != NULL`，结果恒为 `UNKNOWN`，整条 SQL 直接返回 **0 行**！
> 2. **性能坑（无法走反连接）**：虽说 MySQL 8.0.17+ 支持把 `NOT IN` / `NOT EXISTS` 转为 **Antijoin（反连接，只留对面匹配不到的行）**，但官方手册明确指出：**比较列允许为 `NULL` 时，`NOT IN` 大多无法转为反连接**，会退化成慢速逐行校验。
> - **铁律**：查“不在集合里”，**一律优先写 `NOT EXISTS`**（或确保列 `NOT NULL` 后改 `LEFT JOIN ... WHERE 右表主键 IS NULL`）。

---

## 三、优化器救不了谁？相关子查询改写实战

既然普通 `IN` / `EXISTS` 优化器都能自己搞定，为什么线上子查询还是频频慢成龟速？

因为 **半连接改写有硬门槛**：一旦子查询包含 **聚合函数（`AVG` / `COUNT` / `SUM`）**、`HAVING`、`LIMIT`、`UNION`，或被 `OR` 连着其他条件，优化器就无法展开，只能退化成 **`DEPENDENT SUBQUERY`（相关子查询，大白话就是内层依赖外层字段，外层每吐 1 行，内层就重跑 1 遍）**！

典型慢 SQL：“查出金额高于该用户自身历史平均客单价的订单”：
- **慢写法（相关聚合子查询）**：外层扫出 20 万条订单，每行都要按 `o2.user_id = o1.user_id` 重新算一次均值——**同一位用户的均值被反复算了几百遍**，CPU 直接打满！
- **根治改写（派生表预聚合 + `INNER JOIN`）**：把子查询移到 `FROM` 里，先按 `user_id` **一次性** `GROUP BY` 算出所有人的均值表，再与主表关联比较——**20 万次重复计算瞬间变成 1 次聚合**，速度轻松快十倍！

> 💡 **手动把 `IN` 改 `JOIN` 的避坑点**：两表若是**一对多**（1 个用户 50 笔订单），直接 `INNER JOIN` 会把同一用户**重复输出 50 次**！只判断“存在性”时优先保留 `IN` / `EXISTS` 走半连接；若必须写 `JOIN`，务必先在子表 `SELECT DISTINCT user_id` 去重后再关联，别先放大 50 倍再外层硬套 `DISTINCT`。

---

## 四、SQL 改写与 `EXPLAIN` 实测闭环

在 `t_user`（5 万行）与 `t_order`（100 万行）上，把**半连接、`NOT EXISTS` 排雷、相关聚合改写**一次验证到位：

```sql
-- 1. 建表与索引：为关联列 user_id 和筛选列建好联合索引
CREATE TABLE t_user (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '用户主键ID',
    nickname VARCHAR(64) NOT NULL COMMENT '用户昵称',
    vip_level TINYINT NOT NULL DEFAULT 0 COMMENT '会员等级',
    PRIMARY KEY (id),
    KEY idx_vip (vip_level) -- 支撑按会员等级快速过滤小结果集
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户表';

CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '订单主键ID',
    user_id BIGINT UNSIGNED DEFAULT NULL COMMENT '下单用户ID（演示可空列对 NOT IN 的影响）',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    PRIMARY KEY (id),
    KEY idx_ctime_uid (create_time, user_id), -- 覆盖今日下单 user_id
    KEY idx_uid_amt (user_id, amount)         -- 覆盖按用户聚合客单价
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单表';

-- 2. 场景一：查今日下过单的用户（MySQL 8.0/8.4 下 IN 与 EXISTS 自动走同等半连接）
EXPLAIN SELECT u.id, u.nickname FROM t_user u
WHERE EXISTS (
    SELECT 1 FROM t_order o
    WHERE o.user_id = u.id AND o.create_time >= '2026-12-21 00:00:00'
); -- 紧跟执行 SHOW WARNINGS; 可亲眼看到 MySQL 改写出的 semi join 语句

-- 3. 场景二：查今日未下单 VIP 用户（用 NOT EXISTS 免疫 NULL 坑并触发反连接）
EXPLAIN SELECT u.id, u.nickname FROM t_user u
WHERE u.vip_level = 3
  AND NOT EXISTS (
      SELECT 1 FROM t_order o
      WHERE o.user_id = u.id AND o.create_time >= '2026-12-21 00:00:00'
  );

-- 4. 场景三（慢写法）：相关聚合子查询，退化为 DEPENDENT SUBQUERY 逐行重算
EXPLAIN SELECT o1.id, o1.user_id, o1.amount FROM t_order o1
WHERE o1.create_time >= '2026-12-01 00:00:00'
  AND o1.amount > (SELECT AVG(o2.amount) FROM t_order o2 WHERE o2.user_id = o1.user_id);

-- 5. 场景三（根治改写）：派生表一次预聚合 + INNER JOIN，彻底消灭重复计算
EXPLAIN SELECT o1.id, o1.user_id, o1.amount
FROM t_order o1
INNER JOIN (
    SELECT user_id, AVG(amount) AS avg_amt -- 走 idx_uid_amt 覆盖索引一次算出每人均值
    FROM t_order WHERE user_id IS NOT NULL GROUP BY user_id
) avg_t ON o1.user_id = avg_t.user_id
WHERE o1.create_time >= '2026-12-01 00:00:00' AND o1.amount > avg_t.avg_amt;
```

查看 `EXPLAIN` 核心执行路径，高下立判：

```text
-- MySQL 8.0 / 8.4 LTS EXPLAIN 核心执行路径对照
场景               | select_type        | table       | type   | key           | Extra
-------------------|--------------------|-------------|--------|---------------|-----------------------------------
EXISTS 查今日下单  | MATERIALIZED       | o           | range  | idx_ctime_uid | Using where; Using index（物化小表）
                   | SIMPLE             | <subquery2> | ALL    | NULL          | NULL（300行小临时表驱动主表！）
                   | SIMPLE             | u           | eq_ref | PRIMARY       | NULL（仅按主键精准点查 300 次）
NOT EXISTS 未下单  | SIMPLE             | u           | ref    | idx_vip       | Using where（VIP小表驱动）
                   | SIMPLE             | o           | ref    | idx_uid_amt   | Using where; Not exists（反连接短路）
相关聚合（改写前） | PRIMARY            | o1          | range  | idx_ctime_uid | Using where
                   | DEPENDENT SUBQUERY | o2          | ref    | idx_uid_amt   | Using index（外层每行都重算一次！）
派生表JOIN（改写后）| DERIVED           | t_order     | index  | idx_uid_amt   | Using where; Using index（一次算完）
                   | PRIMARY            | o1          | range  | idx_ctime_uid | Using where
                   | PRIMARY            | avg_t       | ref    | <auto_key0>   | Using where（自动建索引关联）
```

**闭环清晰可见**：改写前 `DEPENDENT SUBQUERY` 把内层聚合反复鞭尸数万次；改写后 `DERIVED` 一次性走覆盖索引算完均值，并由 MySQL 自动生成 `<auto_key0>` 精准关联，轻松快出十倍以上！

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，子查询优化思路相通，但看执行计划要抓住 **2 个关键差异**：

1. **半连接算子命名不同，但同样拉齐 `IN` 与 `EXISTS`**：达梦会把等价 `IN` / `EXISTS` 展开为半连接，执行计划中出现 **`#HASH LEFT SEMI JOIN2`**、**`#HASH RIGHT SEMI JOIN2`**（哈希半连接）或 **`#INDEX JOIN SEMI JOIN2`**（索引半连接）；`NOT EXISTS` 则附带 **`(ANTI)`** 标记表示反连接。只要用 `DBMS_STATS` 保持统计信息新鲜，普通 `IN` 与 `EXISTS` 往往生成同一份最优计划。
2. **盯紧 `#SPL2` 算子与 `NOT IN` 空值雷**：无法展开的相关子查询在达梦里会落成 **`#SPL2`**（相关子查询定位算子，由 `SUBQ_CVT_SPL_FLAG`、`ENABLE_RQ_TO_NONREF_SPL` 控制，缺省均为 `1`）；见到大表 `#SPL2` 同样应改写为预聚合 `JOIN`。达梦官方文档同样明确警示 **`NOT IN` 遇 `NULL` 返回空集**（多列无索引还会退化为 `#HASH LEFT SEMI MULTIPLE JOIN`），跨库务必统一改用 **`NOT EXISTS`**。

```sql
-- 1. 达梦 DM8：检查相关子查询展开相关动态参数
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI
WHERE PARA_NAME IN ('SUBQ_CVT_SPL_FLAG', 'ENABLE_RQ_TO_NONREF_SPL');

-- 2. 达梦实操：刷新统计信息后用 NOT EXISTS，确认出现 SEMI JOIN / (ANTI) 且无大表 #SPL2
CALL DBMS_STATS.GATHER_TABLE_STATS(USER, 'T_ORDER'); -- 避免统计过期选错小表方向
EXPLAIN SELECT u.id, u.nickname FROM t_user u
WHERE u.vip_level = 3
  AND NOT EXISTS (SELECT 1 FROM t_order o WHERE o.user_id = u.id AND o.create_time >= TIMESTAMP '2026-12-21 00:00:00');
```

---

## 六、今日速记口诀与下篇预告

把子查询优化心法压成 4 句速记口诀：

1. **小表驱动大表**：小表看的是 **`WHERE` 过滤后的结果集行数**，且被驱动表关联列必建索引。
2. **`IN` 与 `EXISTS` 别死背老口诀**：MySQL 8.0 / 8.4 默认开启 **Semijoin 半连接**，等价写法自动选小表驱动，`EXPLAIN` + `SHOW WARNINGS` 一查便知。
3. **见 `NOT IN` 必换 `NOT EXISTS`**：彻底躲开 `NULL` 清空结果的逻辑雷，又能稳吃反连接优化。
4. **见 `DEPENDENT SUBQUERY`（达梦 `#SPL2`）立改 `JOIN`**：相关聚合子查询拆成派生表一次预聚合再关联，消灭逐行重算。

> 👉 **下篇预告**：今天提到“被驱动表没索引时 MySQL 8.0/8.4 会改用 Hash Join”，可多表 `JOIN` 底层到底有哪些连接算法？为什么大厂规约常提醒慎做多表大关联？下一篇 **《SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍》**，带你彻底看透多表关联的底层引擎！
