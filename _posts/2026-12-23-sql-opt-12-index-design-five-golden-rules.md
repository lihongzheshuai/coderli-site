---
layout: post
title: "SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则"
date: 2026-12-23 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-12-index-design-five-golden-rules
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 12
tags: ["SQL", "MySQL", "数据库优化", "索引设计", "前缀索引", "达梦DM8"]
description: "为了查得快一口气建了 12 个索引，结果下单写入直接卡死？本文用字典目录类比，基于 MySQL 8.0/8.4 讲透索引写放大、区分度测算、前缀索引避坑与 5 条平衡原则，附达梦 DM8 对照。"
---

前十一篇我们一直在讲“查得慢先加索引”，结果不少同学走上了另一个极端：既然索引这么快，干脆把性别、状态、邮箱、手机号、创建时间一口气全加上单列索引！测试库看不出问题，上线两周后却彻底翻车：查询没见快多少，用户注册和资料更新耗时飙升 5 倍，磁盘空间也凭空涨了一倍。

用**“给厚字典编目录”**一秒看懂原因：字典配 1 份拼音目录，查字飞快；可如果你配了拼音、部首、笔画、页码、词频等 **12 套目录**，以后每新加 1 个字，就得把 12 本目录册全翻出来改一遍，目录页塞满还得撕开重装订！

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，吃透多建索引的隐性代价、区分度与前缀索引长度的科学算法，以及一套经得起线上考验的 **5 条建索引黄金平衡原则**。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 10 篇**：[SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？](https://www.coderli.com/sql-opt-10-in-exists-subquery-rewrite/)
> - **第 11 篇**：[SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍](https://www.coderli.com/sql-opt-11-join-algorithms-and-denormalization/)
> - **第 12 篇（本文）**：SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则
> - **第 13 篇（预告）**：SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？
> - **第 14 篇（预告）**：SQL 与数据库优化（十四）：断电数据为什么不丢？大白话讲清 Redo Log、Undo Log 与 Binlog 三大日志

<!--more-->

## 一、每多建一个索引，数据库暗地里多干了多少活？

InnoDB 技术上限允许单表建 **64 个二级索引**，但生产环境超过 5~6 个就会明显“喘不过气”。每多建 1 个索引，本质都是多维护一棵独立的 **B+ 树**，带来 **3 笔硬账单**：

1. **写入放大（Write Amplification，大白话就是“写 1 行数据，底层被迫改 N 棵树”）**：每次 `INSERT` 除了写聚簇索引，还得把记录逐一插进所有二级索引；`UPDATE` 只要动到索引列，就要先删旧节点、再插新节点。数据页塞满时会触发**页分裂（Page Split，把满页硬拆两半挪数据）**，产生大量随机 I/O 与 Redo / Undo 日志。
   - **版本时效提醒**：MySQL 8.0 中 `innodb_change_buffering` 默认为 `all`（先缓冲非唯一二级索引写入再合并），但 **MySQL 8.4 LTS 已把默认值改为 `none`**（现代 NVMe/SSD 随机写极快，关闭可避开崩溃恢复与合并开销）。可即便在 SSD 上，多维护十几棵树的 CPU 与日志开销依然成倍增长。
2. **磁盘与内存双重挤占**：多余索引不仅占硬盘，还会把热点业务数据挤出 **Buffer Pool（内存缓冲池）**，拖垮整体缓存命中率。
3. **优化器更易选错路**：候选索引过多会拉长执行计划评估耗时，统计信息稍有偏差就会选错索引，出现“加个新索引，老接口突然变慢”的怪事。

---

## 二、区分度测算：为什么性别、状态列别单独建索引？

判断一列值不值得建索引，核心指标是**区分度（Selectivity，大白话就是“这列里不重复的值占比有多高”）**，计算公式非常简单：

```text
区分度 = COUNT(DISTINCT 列名) / COUNT(*)
```

主键每行唯一，区分度是 `1.0`；而 100 万行表里的 `gender`（性别）只有 2 个值，区分度低至 **`0.000002`**。

**为什么低区分度列单建索引纯属白忙？** 查询 `WHERE gender = 1` 大约命中 **50 万行**。如果硬走二级索引，数据库要带着 50 万个主键做 **50 万次随机回表**（跳回聚簇索引拿整行），比从头到尾顺序扫全表（`ALL`）慢上好几倍！因此 MySQL 优化器会直接**弃用该索引、改走全表扫描**——结果查询没享到福，每次增删改却白白交维护税。

> 💡 **两条实战例外**：
> 1. **数据极度倾斜**：例如订单 `status` 中 99.5% 已完成、仅 **0.5%** 待支付，高频专查“待支付”时建索引反而收益极高；
> 2. **放进联合索引打配合**：`gender` 或 `is_deleted` 不单建索引，但放进 `(user_id, is_deleted)` 联合索引里既减少回表过滤，又能促成覆盖索引。

---

## 三、长字符串救星：前缀索引的长度怎么科学拍板？

遇到高区分度但很长的列（如 `email VARCHAR(128)`、地址），整列建索引太占空间。InnoDB 在默认 16 KB 页与 `DYNAMIC` 行格式下，索引键上限为 **3072 字节**（旧版 `COMPACT` 行格式仅 767 字节，即 `utf8mb4` 下最多 191 字符）；而且索引键越长，单页塞的记录越少、B+ 树越高。

这时可用**前缀索引（Prefix Index，大白话就是“只拿字符串前 N 个字符编目录”）**：`KEY idx_email_pre (email(14))`（MySQL 括号里的 `14` 对 `VARCHAR`/`TEXT` 按**字符数**算）。

长度 `N` 绝不拍脑袋！用 `LEFT(col, N)` 跑一条梯度区分度 SQL，选**区分度已逼近整列 95% 以上、再加长收益很小的拐点**（如全列 `0.998`，前 6 位 `0.62`，前 14 位 `0.991`，前 18 位 `0.996`，选 `14` 最划算）。

**前缀索引必记 2 个天生短板**：
1. **无法触发覆盖索引（`Using index`）**：索引只存前 14 位，即使只 `SELECT email` 也必须**回表**核对完整字符串；
2. **无法消除 `ORDER BY` 排序**：第 15 位之后的顺序索引不知道，按该列排序仍会出现 `Using filesort`。

> 🔧 **进阶小技巧**：若前缀高度雷同（如全以 `https://www.coderli.com/` 开头的 URL），可把字符串**倒序存入冗余列**再建前缀索引，或增设 `INT UNSIGNED` 列存 `CRC32(url)`，查时写 `WHERE url_crc = CRC32('https://www.coderli.com/a') AND url = 'https://www.coderli.com/a'`。

---

## 四、建索引的 5 条黄金平衡原则与 SQL 实测闭环

收拢为日常建表评审可直接照做的 **5 条黄金原则**：

1. **单表克制数量，定期清理冗余与僵尸索引**：单表建议控制在 **5 个以内**；用 MySQL 8.0/8.4 内置的 `sys.schema_redundant_indexes` 与 `sys.schema_unused_indexes` 定期巡检，删前先用**不可见索引（Invisible Index，让优化器暂时看不见但底层继续维护，随时秒级回滚）**灰度观察。
2. **先算区分度再下手，低区分度列不单建**：用 `COUNT(DISTINCT col) / COUNT(*)` 决策，性别与删除位不单建。
3. **能合就合，优先用联合索引覆盖核心查询**：有 `(tenant_id, create_time)` 就绝不再单建 `(tenant_id)`，后者纯属冗余。
4. **长串精算前缀拐点，认清回表与排序边界**：确认该列不需覆盖索引或排序后再上前缀索引。
5. **极小表与高频更新列别乱加索引**：几千行小表全扫不到 1 毫秒；每秒暴改的浏览量、库存列建索引只会疯狂页分裂。

下面用 `t_member` 表走通**测算前缀 → 建索引 → 查冗余 → 不可见灰度删索引**完整闭环：

```sql
-- 1. 建表：包含低区分度冗余索引 idx_gender、前缀被覆盖的 idx_tenant 与推荐联合索引
CREATE TABLE t_member (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '会员主键ID',
    tenant_id INT UNSIGNED NOT NULL COMMENT '租户ID',
    email VARCHAR(128) NOT NULL COMMENT '登录邮箱（长字符串）',
    gender TINYINT NOT NULL DEFAULT 0 COMMENT '性别：0未知 1男 2女（低区分度）',
    create_time DATETIME NOT NULL COMMENT '注册时间',
    PRIMARY KEY (id),
    KEY idx_gender (gender),                          -- 反面教材：低区分度单列索引
    KEY idx_tenant (tenant_id),                       -- 反面教材：被下方联合索引最左前缀冗余覆盖
    KEY idx_tenant_ctime (tenant_id, create_time)     -- 推荐：同时覆盖租户过滤与时间排序
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='会员表';

-- 2. 科学测算 email 最佳前缀长度（找到逼近整列区分度的最小 N）
SELECT
    ROUND(COUNT(DISTINCT email) / COUNT(*), 4)            AS sel_full, -- 整列区分度基准
    ROUND(COUNT(DISTINCT LEFT(email, 6)) / COUNT(*), 4)   AS sel_6,    -- 前 6 字符区分度
    ROUND(COUNT(DISTINCT LEFT(email, 10)) / COUNT(*), 4)  AS sel_10,   -- 前 10 字符区分度
    ROUND(COUNT(DISTINCT LEFT(email, 14)) / COUNT(*), 4)  AS sel_14    -- 前 14 字符区分度
FROM t_member;

-- 3. 实测前 14 位区分度已达标，为 email 建立前缀索引（节省空间与树高）
ALTER TABLE t_member ADD INDEX idx_email_pre (email(14));

-- 4. 巡检冗余索引（MySQL 8.0 / 8.4 内置视图，直接给出清理 SQL）
SELECT table_name, redundant_index_name, dominant_index_name, sql_drop_index
FROM sys.schema_redundant_indexes
WHERE table_schema = DATABASE(); -- 精准抓出 idx_tenant 被 idx_tenant_ctime 覆盖

-- 5. 生产安全删索引两步法：先改 INVISIBLE 灰度观察，确认无慢查询再彻底 DROP
ALTER TABLE t_member ALTER INDEX idx_gender INVISIBLE; -- 毫秒生效，异常时改 VISIBLE 秒恢复
ALTER TABLE t_member DROP INDEX idx_gender, DROP INDEX idx_tenant; -- 观察期满后执行清理
```

用 `EXPLAIN` 对照四种查询的真实表现，效果一目了然：

```text
-- MySQL 8.0 / 8.4 LTS 索引选型 EXPLAIN 效果对照（100 万行 t_member）
查询场景                                  | 命中索引        | type | Extra 关键结论
------------------------------------------|-----------------|------|----------------------------------
WHERE gender = 1（单建 idx_gender）       | NULL（被弃用）  | ALL  | 回表代价高于全扫，白交写入维护税
WHERE email = 'alice.chen@example.com'    | idx_email_pre   | ref  | Using where（必须回表校全值）
ORDER BY email LIMIT 20（仅前缀索引）     | NULL            | ALL  | Using filesort（前缀无法消排序）
WHERE tenant_id = 7 ORDER BY create_time  | idx_tenant_ctime| ref  | 联合索引吃满，可放心删 idx_tenant
```

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，索引数量越多写入越慢的底层规律一致，但语法与选型有 **3 个必须避开的差异**：

1. **无 MySQL 式原生前缀索引**：达梦不支持 `ON t(email(14))` 语法，直接照搬会报语法错或被误解析为多列。若只需按固定前缀检索长串，需改建**函数索引** `SUBSTR(email, 1, 14)`，且**避坑**：查询 `WHERE` 必须原样写 `SUBSTR(email, 1, 14) = 'alice.chen@exa'`（再补 `AND email = 'alice.chen@example.com'` 精确比对）才能命中索引，直接查原列会退化全表扫描！另外达梦 `CLOB`、`TEXT` 仅支持全文索引，`BLOB` 不能建任何索引。
2. **低区分度列多出“位图索引”，但 OLTP 高并发严禁乱用**：达梦支持针对低基数列（如性别、状态）的 **位图索引（`CREATE BITMAP INDEX`）**，在报表与数据仓库（OLAP）多条件 `AND`/`OR` 过滤下极快；但官方文档明确约束：**含位图索引的表不支持并发插入、删除和更新操作**（且存在 `CLUSTER KEY` 的表不可建位图索引），高频交易业务表切忌乱建！
3. **清理僵尸索引同样有“监控 + 不可见”双保险**：达梦同样支持对用户二级索引开启 `MONITORING USAGE` 追踪是否真正命中（查 `SYS.V$OBJECT_USAGE` 视图的 `USED` 列），并配合 `INVISIBLE` 灰度隐身确认无慢查询后再彻底删除：

```sql
-- 1. 达梦 DM8：用函数索引模拟前缀检索（查询须同步写 SUBSTR 才能走索引）
CREATE INDEX idx_member_email_pre ON t_member (SUBSTR(email, 1, 14));
EXPLAIN SELECT * FROM t_member
WHERE SUBSTR(email, 1, 14) = 'alice.chen@exa' AND email = 'alice.chen@example.com';

-- 2. 达梦 DM8：监控二级索引使用情况并灰度隐身（仅支持用户二级索引）
ALTER INDEX idx_member_gender MONITORING USAGE;  -- 若为自动监控模式需先设 MONITOR_INDEX_FLAG=0
SELECT INDEX_NAME, USED, START_MONITORING FROM SYS."V$OBJECT_USAGE"; -- USED='NO' 表示未命中
ALTER INDEX idx_member_gender INVISIBLE;         -- 灰度观察无异常后再 DROP INDEX idx_member_gender;
```

---

## 六、今日速记口诀与下篇预告

把今天“平衡建索引”浓缩成 4 句速记口诀：

1. **一树一笔账，单表慎超 5**：每多 1 个索引就多 1 棵 B+ 树要同步写入，还挤占 Buffer Pool 内存。
2. **先算区分度，低值不单建**：`COUNT(DISTINCT col)/COUNT(*)` 过低易被弃用；除非极度倾斜，否则只进联合索引不单建。
3. **长串选前缀，切记两短板**：用 `LEFT(col, N)` 找区分度拐点，但前缀索引**不能覆盖、不能消排序**；删旧索引先 `INVISIBLE` 灰度再 `DROP`。
4. **达梦记三异**：无原生前缀索引改用 `SUBSTR` 函数索引；位图索引只给报表库、禁入高并发交易表；清理前查 `V$OBJECT_USAGE` 配 `INVISIBLE`。

> 👉 **下篇预告**：搞懂了多建索引拖慢写入，那实际遇到**批量写入 10 万行，或清理半年前 500 万条历史日志**时，为什么一条大 `DELETE` 能直接拖垮整个线上业务？下一篇 **《SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？》**，教你把大写入与大删除做得丝滑平稳！
