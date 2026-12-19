---
layout: post
title: "SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战"
date: 2026-12-19 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-08-group-by-and-count-optimization
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 8
tags: ["SQL", "MySQL", "数据库优化", "COUNT", "GROUP BY", "达梦DM8"]
description: "终结 COUNT(*)、COUNT(1) 与 COUNT(字段) 的性能争论！拆解 MySQL 8.0/8.4 聚合路径、联合索引消除 GROUP BY 临时表与大表计数方案，附达梦 DM8 对照。"
---

刚用联合索引把 `ORDER BY` 的 `Using filesort` 压下去，小王转头上线“运营看板”接口又卡了 4 秒：顶部统计全表订单总数，下面按店铺分组统计已支付单量。一跑 `EXPLAIN`，`Extra` 亮起红灯——**`Using temporary`**！群里还争论起来：“把 `COUNT(*)` 改成 `COUNT(1)` 是不是就能快一倍？”

用仓库盘点一秒看懂：**数一共有几个箱子**，瞄一眼货位目录就点清了（`COUNT(*)`）；但若老板问**“写了加急备注的箱子有几个”**，就得挨个翻看箱子备注栏是不是空的（`COUNT(可空字段)`）。而 `GROUP BY` 慢在哪？箱子乱堆时，你只能拿张草稿纸按店铺画“正”字累加，纸写满还得换本子搬去角落翻查——这张草稿纸就是**临时表**。

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，一次终结 `COUNT` 争论，讲透 `GROUP BY` 消除临时表与大表计数方案。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 6 篇**：[SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）](https://www.coderli.com/sql-opt-06-eight-index-invalidation-traps/)
> - **第 7 篇**：[SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序](https://www.coderli.com/sql-opt-07-order-by-eliminate-filesort/)
> - **第 8 篇（本文）**：SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战
> - **第 9 篇（预告）**：SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法
> - **第 10 篇（预告）**：SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？

<!--more-->

## 一、终结争论：`COUNT(*)`、`COUNT(1)`、`COUNT(字段)` 谁更快？

先搞清根源：**为什么 InnoDB 不在表头直接记个总行数，查 `COUNT(*)` 秒出呢？**

因为 InnoDB 支持事务与 **MVCC（多版本并发控制，大白话就是多个并发事务同时读写时，各自按开启时刻看到一份独立的数据快照）**。同一秒，事务 A 新插了 3 行未提交，事务 B 看到 100 万行，事务 A 自己看到 100 万零 3 行——**全表不存在一个对所有人同时成立的精确总数**。因此 InnoDB 必须遍历索引，数出对当前事务可见的行数（早期 MyISAM 引擎能瞬间返回，只因不支持事务和行锁，现代生产基本已淘汰）。

在此基础上，4 种写法的底层差异一目了然：

1. **`COUNT(*)` 与 `COUNT(1)`：完全一致，零性能差！**
   - 别再信“`COUNT(*)` 会读出全部字段”的误传。MySQL 8.0 / 8.4 官方手册明确指出：**InnoDB 对 `COUNT(*)` 与 `COUNT(1)` 处理方式完全相同，没有任何性能差别**。
   - 二者都不解包具体列值，优化器会自动挑选**体积最小的二级索引**遍历（叶子节点只含索引列 + 主键，比存整行的聚簇索引瘦小得多，扫描页数大减；无二级索引时才扫聚簇索引，并可借 `innodb_parallel_read_threads` 并行扫描）。**规范一律写标准 SQL `COUNT(*)`**。
2. **`COUNT(主键 id)`：效率近乎持平，但语义不如 `COUNT(*)`**
   - 主键天然 `NOT NULL`，每个二级索引叶子又自带主键，MySQL 8.0/8.4 同样可走最瘦二级索引计数，但日常无须刻意替代 `COUNT(*)`。
3. **`COUNT(普通非空列)` vs `COUNT(普通可空列)`：可空列最慢且跳过 `NULL`！**
   - `COUNT(expr)` 只统计 **`expr IS NOT NULL`** 的行。若写的是**可空且无索引的列**（如 `COUNT(remark)`），InnoDB 无法借二级索引偷懒，被迫全扫宽大的**聚簇索引**、逐行解包判空，I/O 翻倍还漏掉 `NULL` 行！

一张速查表直接定调：

| 写法 | 是否统计 `NULL` 行 | InnoDB 优先扫描路径 | 性能与选用建议 |
| --- | --- | --- | --- |
| `COUNT(*)` | ✅ 全部行 | 最小二级索引（无则聚簇索引） | **🥇 首选标准写法**，与 `COUNT(1)` 等效 |
| `COUNT(1)` | ✅ 全部行 | 与 `COUNT(*)` 完全相同 | 无性能差，无需刻意替换 `COUNT(*)` |
| `COUNT(主键)` | ✅ 全部行 | 最小二级索引（主键恒非空） | 接近 `COUNT(*)`，可读性略逊 |
| `COUNT(非空列)` | ✅ 全部行 | 自身索引或最小索引 | 表达特定业务语义时才用 |
| `COUNT(可空列)` | ❌ 跳过 `NULL` | 须读该列判空（无索引全表扫） | **最慢**；仅在确需排除 `NULL` 时使用 |

---

## 二、`GROUP BY` 为什么亮起 `Using temporary`？靠索引彻底消除

执行 `SELECT shop_id, COUNT(*) FROM t_order WHERE status = 1 GROUP BY shop_id` 时，`EXPLAIN` 亮起 **`Using temporary`（使用内部临时表，大白话就是数据没按分组键排齐，MySQL 只好另建草稿表把同组行归拢累加）**。

若 `status = 1` 筛出的 10 万行里 `shop_id` 杂乱分散，执行器只能建内部临时表、以 `shop_id` 为键逐行累加。**MySQL 8.0 / 8.4 LTS** 默认采用 **`TempTable`** 内存存储引擎（替代早期 5.7 的 `MEMORY` 引擎），单表内存上限受 **`tmp_table_size`**（默认 `16 MiB`）限制，全局上限受 **`temptable_max_ram`**（8.4 默认为总内存 3%、范围 `1 GB ~ 4 GB`）管控；单表超限会自动转为 **`InnoDB` 磁盘临时表**（全局超限则先溢出到内存映射文件再落盘），随机写飙升拖垮接口！线上可结合 `SHOW GLOBAL STATUS LIKE 'Created_tmp_disk_tables';`（统计转 InnoDB 磁盘临时表的次数）与 Performance Schema 的 `memory/temptable/physical_disk` 指标，判断是否正在频繁落盘。

> 💡 **避坑（别照搬 5.7 老教程）**：早期 MySQL 5.7 的 `GROUP BY` 会隐式排序，老教程常加 `ORDER BY NULL` 消 `filesort`。**这是 5.7 历史行为，MySQL 8.0 起（含 8.4 LTS）已彻底移除隐式排序！** 现在写 `GROUP BY` 不会白白触发排序，不必再写 `ORDER BY NULL`；需要有序时显式加 `ORDER BY` 即可。

彻底消除 `Using temporary` 靠 3 招：

1. **紧索引扫描（Tight Index Scan，最常用）**：建联合索引 `(status, shop_id)`。切片内相同的 `shop_id` 紧密相连，执行器顺着索引流式扫描，同组直接在内存 `+1`、换组即吐出结果，**0 临时表、0 回表**。如果业务还要求按单量倒序（`ORDER BY COUNT(*) DESC`），只要先靠索引消掉千万行扫描时的 `Using temporary`，最后只对几百家店铺的汇总结果做内存排序，耗时微乎其微。
2. **松散索引扫描（Loose Index Scan，极致提速）**：当只需分组去重或求 `MIN()`/`MAX()`（如按店铺取最早下单时间），且联合索引 `(shop_id, create_time)` 匹配时，MySQL 像翻字典跳页一样每组只读边界值，`EXPLAIN` 的 `Extra` 会亮出 **`Using index for group-by`**。
3. **过滤提前进 `WHERE`，别塞给 `HAVING`**：`WHERE` 分组前减负、`HAVING` 分组后筛聚合结果；普通字段条件务必放 `WHERE`。

---

## 三、SQL 与 `EXPLAIN` 实测闭环 + 大表计数 3 招

在千万行订单表 `t_order` 上，用 5 条 SQL 一次验明效果：

```sql
-- 1. 建表：并列准备单列索引与面向 GROUP BY 的联合索引
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付 2已完成',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    remark VARCHAR(200) DEFAULT NULL COMMENT '买家备注（可空）',
    PRIMARY KEY (id),
    KEY idx_status (status),                 -- 仅覆 WHERE，按 shop_id 分组乱序
    KEY idx_st_shop (status, shop_id),       -- WHERE 等值 + GROUP BY 紧索引扫描
    KEY idx_shop_ct (shop_id, create_time)   -- 支撑分组求 MIN() 的松散索引扫描
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单表';

-- SQL1（踩坑）：统计可空无索引列 -> 全扫聚簇索引逐行判空
EXPLAIN SELECT COUNT(remark) FROM t_order;

-- SQL2（规范）：总行数写 COUNT(*) -> 自动挑最瘦二级索引 idx_status
EXPLAIN SELECT COUNT(*) FROM t_order;

-- SQL3（踩坑）：仅走 idx_status，shop_id 无序 -> 亮起 Using temporary
EXPLAIN SELECT shop_id, COUNT(*) FROM t_order FORCE INDEX (idx_status)
WHERE status = 1 GROUP BY shop_id;

-- SQL4（根治）：命中 idx_st_shop -> 紧索引流式累加，0临时表 + 0回表
EXPLAIN SELECT shop_id, COUNT(*) FROM t_order
WHERE status = 1 GROUP BY shop_id;

-- SQL5（进阶）：按店铺取最早下单时间 -> 松散索引跳组扫描
EXPLAIN SELECT shop_id, MIN(create_time) FROM t_order GROUP BY shop_id;
```

`EXPLAIN` 核心列对照一目了然：

```text
-- MySQL 8.0 / 8.4 LTS EXPLAIN 核心列对照
场景                   | type  | key         | Extra
-----------------------|-------|-------------|----------------------------------------
SQL1 COUNT(可空无索引) | ALL   | NULL        | NULL（扫整张聚簇索引，逐行判 remark 非空）
SQL2 COUNT(*)          | index | idx_status  | Using index（自动选最瘦二级索引）
SQL3 GROUP BY 缺索引   | ref   | idx_status  | Using temporary（回表 + 建临时表汇总）
SQL4 联合索引消临时表   | ref   | idx_st_shop | Using index（紧索引有序流式汇总，0临时表）
SQL5 分组求 MIN()      | range | idx_shop_ct | Using index for group-by（松散跳组扫描）
```

**延伸实战：千万行大表写了 `COUNT(*)` 仍要扫几百毫秒怎么办？** 按业务精度选 3 招：

1. **允许估算（容量/大盘粗估）**：查 `SHOW TABLE STATUS LIKE 't_order'` 或 `INFORMATION_SCHEMA.TABLES` 的 `TABLE_ROWS`（InnoDB 采样估算，误差可达 40%~50%；MySQL 8.0/8.4 默认受 `information_schema_stats_expiry = 86400` 缓存 24 小时，需要最新估值可先在会话设 `SET information_schema_stats_expiry = 0`）。
2. **要求精准且高频读**：用 **Redis 计数器**或独立汇总表在写入/取消时异步增减维护并定时对账（高并发写切忌让所有请求抢改数据库同一行计数，避免行锁热点）。
3. **交互降级（最省心）**：总数超阈值直接显示“10 万+ 条”或“上一页/下一页”，**压根不发全表 `COUNT(*)`**！

---

## 四、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，计数与分组的底层算子和规则有 3 处关键差异：

1. **无条件 `COUNT(*)` 靠 `WITH COUNTER` + `#FAGR2` 秒出，但高写集群须关闭**：与 InnoDB 不同，达梦建表**默认开启 `WITH COUNTER` 属性**（表控制页动态维护精确总行数），无 `WHERE` 的 `SELECT COUNT(*) FROM t_order` 会直接走 **`#FAGR2`（快速聚集）**，无需扫表即可毫秒级返回！但高频并发增删——尤其 **DMDSC 共享存储集群**多节点同时写一表时，维护计数器会让控制页频繁在节点间争用传递；官方明确建议对这类表执行 `ALTER TABLE ... WITHOUT COUNTER` 关闭（关闭后退回 `#AAGR2` + `#SSCN` 二级索引扫描）。
2. **`GROUP BY` 盯紧 `#HAGR2` 转 `#SAGR2`**：无索引时达梦走 **`#HAGR2`（HASH 分组聚集）**，靠内存哈希表汇总，量大易刷盘（可用 `SET AUTOTRACE TRACEONLY` 看 `MEM_USED`/`DISK_USED`）；建好匹配联合索引并收集统计信息后，优化器可切为 **`#SAGR2`（流分组聚集）**，顺着有序索引流式归组，显著省内存。
3. **迁移高频报错 `[-4080]: 不是 GROUP BY 表达式`**：老 MySQL 若关过 `ONLY_FULL_GROUP_BY`、在 `SELECT` 里混写非分组列，迁到达梦默认模式会立刻报 **`-4080`**。治本是补全 `GROUP BY` 列或用 `MAX()/MIN()` 包裹；过渡期才考虑动态开 `GROUP_OPT_FLAG = 1` 或切 MySQL 兼容模式（`COMPATIBLE_MODE = 4`，需重启）。

```sql
-- 1. 达梦 DM8：无条件 COUNT(*) 默认借 WITH COUNTER 走 #FAGR2 极速返回
EXPLAIN SELECT COUNT(*) FROM t_order;

-- 2. DMDSC 集群或高频写入表，按官方建议关闭行计数器避免控制页争用
ALTER TABLE t_order WITHOUT COUNTER;

-- 3. 建联合索引并更新统计信息，推动 GROUP BY 从 #HAGR2 切为 #SAGR2（流分组）
CREATE INDEX idx_dm_st_shop ON t_order(status, shop_id);
CALL DBMS_STATS.GATHER_TABLE_STATS(USER, 'T_ORDER');

-- 4. 验证执行计划已转为 #SAGR2；遇 -4080 报错优先把非分组列补齐或包聚合函数
EXPLAIN SELECT shop_id, COUNT(*) FROM t_order WHERE status = 1 GROUP BY shop_id;
```

---

## 五、今日速记口诀与下篇预告

把今天聚合与分组提速的心法压成 4 句口诀：

1. **数总数一律 `COUNT(*)`**：InnoDB 下 `COUNT(*)` 与 `COUNT(1)` 零差异，自动走最瘦二级索引；非必要别写 `COUNT(可空列)`。
2. **消临时表靠有序索引**：`WHERE` 等值列在前、`GROUP BY` 分组列紧跟，流式累加零 `Using temporary`；MySQL 8.0/8.4 无需再写 `ORDER BY NULL`。
3. **千万级总数巧绕行**：粗估查表状态、精准走 Redis/汇总表、展示能降级“10 万+”就别硬扫全表。
4. **达梦盯三符一报错**：无条件计数看 `#FAGR2`（高写集群关 `COUNTER`），分组把 `#HAGR2` 优成 `#SAGR2`，遇 `-4080` 规范写全 `GROUP BY`。

> 👉 **下篇预告**：搞定排序与聚合，分页列表里还有一个隐藏杀手——为什么翻到第 1 页只要 2 毫秒，翻到 `LIMIT 1000000, 20` 却要足足 5 秒？下一篇 **《SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法》**，带你从根上治好深分页顽疾！
