---
layout: post
title: "SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍"
date: 2026-12-22 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-11-join-algorithms-and-denormalization
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 11
tags: ["SQL", "MySQL", "数据库优化", "JOIN", "表设计", "达梦DM8"]
description: "订单列表四表 JOIN 上线就超时？本文用核对快递单类比，基于 MySQL 8.0/8.4 讲透 INLJ、已移除 BNL 与 Hash Join 原理，拆解慎超 3 表原因与反范式冗余口诀，附达梦 DM8 对照。"
---

做电商或后台系统时，你一定写过这种看似很“规范”的 SQL：订单列表页要展示订单号、实付金额、下单人昵称、商户名称和主商品标题。按课本教的“第三范式”，数据严丝合缝拆在 4 张表里，开发随手写了个 4 表 `JOIN`。测试库 500 条数据 8 毫秒出结果，上线后数据涨到几百万行，接口直接飙到 3 秒超时！

用“核对快递单”一秒看懂原因：手里有 **200 张今日快递单**，要从 **100 万条收件人档案**里查电话。若档案按编号排好目录，拿 1 张单翻 1 次目录，200 次秒完（这就是 **索引嵌套循环**）；若档案没目录，笨办法是每拿 1 张单就把 100 万页重翻一遍；聪明办法是先把 200 张单做成一张内存速查表，再把档案从头到尾过 1 遍直接配对（这就是 **Hash Join**）。

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，吃透多表 `JOIN` 底层算法、为什么高并发慎超 3 表关联，以及何时该“反范式”适度冗余换取十倍提速。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 9 篇**：[SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法](https://www.coderli.com/sql-opt-09-deep-pagination-optimization/)
> - **第 10 篇**：[SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？](https://www.coderli.com/sql-opt-10-in-exists-subquery-rewrite/)
> - **第 11 篇（本文）**：SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍
> - **第 12 篇（预告）**：SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则
> - **第 13 篇（预告）**：SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？

<!--more-->

## 一、被驱动表有索引 vs 没索引：三种 JOIN 算法一次看懂

上一篇我们讲过，两表关联分**驱动表（先查出来、往外吐数据的表）**和**被驱动表（拿来匹配查找的表）**。MySQL 底层究竟选哪种连接算法，核心就看一句话：**被驱动表的连接列上有没有可用索引**。

### 1. 有索引：Index Nested-Loop Join（INLJ，索引嵌套循环连接）

**大白话**：外层小结果集每吐出 1 行，就拿着连接值去被驱动表的 B+ 树索引上精准定位（树高通常只有 3~4 层）。

假设驱动表筛选后剩 `M = 200` 行，被驱动表有 `N = 100` 万行，总开销约 `M × logN` 次索引查找——**200 次树查询，几毫秒就能结束**！在线高并发业务里的多表 `JOIN`，**99% 都应该落在 INLJ 上**（`EXPLAIN` 里被驱动表的 `type` 为 `eq_ref` 或 `ref`）。

### 2. 无索引的历史方案：Block Nested-Loop Join（BNL，块嵌套循环）

如果被驱动表的连接列**没有索引**，最原始的 Simple NLJ（简单嵌套循环）会把被驱动表整表反复扫 `M` 遍，磁盘 I/O 直接爆炸。

> 📌 **版本时效性提醒（破除老面经误区）**：很多老博客还在讲“没索引会走 `Using join buffer (Block Nested Loop)`”。**注意：那是早期 MySQL 5.7 及 8.0.19 之前的历史行为！** 当年 BNL 是把驱动表成批塞进内存 `join_buffer`，每扫 1 遍被驱动表就和内存里这一批逐条比对，虽减少了磁盘扫描，但内存里仍是 `M × N` 次暴力比对，CPU 照样打满。**从 MySQL 8.0.20 起（含现役 MySQL 8.4 LTS），BNL 已彻底移除，全面由 Hash Join 取代！**

### 3. 无索引的现役主力：Hash Join（哈希连接）

从 **MySQL 8.0.18 引入、8.0.20 起全面接管**（8.4 LTS 默认开启，覆盖内连接、外连接、半连接、反连接），遇到无索引关联时，MySQL 改用 **Hash Join（哈希连接，大白话就是“把小表先建成内存哈希字典，再扫一遍大表 O(1) 查字典配对”）**：

1. **构建阶段（Build）**：把较小的驱动结果集读入内存，按连接列算出哈希值，放进由 `join_buffer_size`（默认仅 **256 KB**）管控的哈希表里；
2. **探测阶段（Probe）**：把另一张表从头扫一遍，每行算哈希值直接撞表匹配，匹配上就输出！

原本 `M × N` 级别的乘法比对，瞬间降维成 **`M + N` 的加法扫描**！但千万别把 Hash Join 当成“不建索引的免死金牌”——它有 **2 个在线致命伤**：
- **双表全扫逃不掉**：就算比 BNL 快十倍，百万行表全扫一遍仍是百毫秒到秒级，高并发请求一来立刻拖垮磁盘和 CPU；
- **超 256 KB 就溢写磁盘**：`join_buffer_size` 默认只有 **256 KB**，构建表稍大就会把哈希分片刷到磁盘临时文件（甚至撞上 `open_files_limit` 文件数上限直接报错），性能断崖式下跌！

---

## 二、为什么高并发核心表限制 3 表以上 JOIN？

不少团队把“禁止超过 3 张表 JOIN”写进开发规约，背后有 **4 个实打实的工程痛点**：

1. **连接顺序阶乘爆炸，优化器容易“选错路”**：`n` 张表关联理论上有 `n!` 种排列顺序（3 张表 6 种，6 张表 720 种）。表一多、统计信息稍有偏差，优化器挑错驱动表，同一条 SQL 昨天 15 毫秒、今天突然飙到 10 秒。
2. **中间结果集放大与排序失控**：多表连完往往还要 `ORDER BY`、`GROUP BY`、`LIMIT`，跨表字段排序很难借用单表索引，极易触发 `Using temporary; Using filesort`（临时表加文件排序）。
3. **数据库是最昂贵、最难扩容的节点**：Java / Go 应用服务器流量涨了随时加机器水平扩容，而数据库主库 CPU 和内存极其金贵；把复杂拼装压力全压在数据库上，高并发下极易引发连接池打满和雪崩。
4. **锁死未来架构演进**：一旦业务发展需要拆分微服务（订单库、用户库、商品库物理隔离）或分库分表，跨库多表 `JOIN` 根本跑不通，全得推倒重写。

> 💡 **实事求是看边界**：后台低频运营报表、对账导出（走只读从库），4~5 张小表只要被驱动表全走主键或高选择性索引，完全可以直接 `JOIN`；真正要严控的，是**核心高并发链路（首页、订单列表、详情页）**的多表大关联。

---

## 三、反范式适度冗余：什么时候该“用空间换时间”？

既然高并发订单列表不想每次都 4 表 `JOIN`，怎么办？答案是：**反范式适度冗余（大白话就是故意打破“一份数据只存一处”的洁癖，在核心主表里多冗余一两个展示字段，换取单表直出、零 JOIN 查询）**。

但冗余不是随便乱抄字段，记住这 **3 条黄金取舍原则**：

1. **高频查询 + 极低频变更 / 天然快照字段 → 果断冗余！**
   - 例如订单表冗余 `shop_name`（下单时的店铺名）、`product_title`（下单时的商品标题）、`buyer_nickname`。既干掉了列表页的高频 `JOIN`，又天然符合业务语义——哪怕商家半年后改了店名，历史订单本来就该展示下单那一刻的快照！
2. **高频变更 + 强一致性字段 → 严禁冗余！**
   - 例如用户账户余额、商品实时库存、会员当前状态。这类字段每秒都在变，冗余到订单表里会引发灾难级的级联更新和脏数据。
3. **既要最新值、又不想大表 JOIN → 应用层拆分单表查 + 内存拼装！**
   - 先单表分页查出 20 条订单，拿到去重后的 20 个 `shop_id`，再发一条 `SELECT id, shop_name FROM t_shop WHERE id IN (...)`（甚至直接查 Redis 缓存），最后在代码里用 `Map` 组装返回。既享受了主键点查的极速，又把拼装计算卸载到了廉价的应用层！

---

## 四、SQL 实测与 `EXPLAIN` 闭环验证

在 `t_shop`（5 万行）和 `t_order`（100 万行）上，把 **Hash Join（无索引）→ INLJ（加索引）→ 反范式冗余免 JOIN** 三阶段放一起实测对比：

```sql
-- 1. 建表：演示关联查询与反范式冗余字段对比
CREATE TABLE t_shop (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '店铺主键ID',
    shop_name VARCHAR(64) NOT NULL COMMENT '店铺名称',
    city_code VARCHAR(16) NOT NULL COMMENT '城市编码',
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='店铺表';

CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '订单主键ID',
    user_id BIGINT UNSIGNED NOT NULL COMMENT '下单用户ID',
    shop_id BIGINT UNSIGNED NOT NULL COMMENT '店铺ID',
    shop_name VARCHAR(64) NOT NULL DEFAULT '' COMMENT '反范式冗余：下单时的店铺名快照',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    PRIMARY KEY (id),
    KEY idx_uid_ctime (user_id, create_time) -- 支撑查某用户的最新订单列表
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单表';

-- 2. 阶段一（反面教材）：查询某城市店铺对应的所有订单，若 t_order.shop_id 无索引
-- MySQL 8.0.20+ / 8.4 会触发 Hash Join（可用 FORMAT=TREE 看清构建表与探测表）
EXPLAIN FORMAT=TREE
SELECT o.id, o.amount, s.shop_name
FROM t_shop s
INNER JOIN t_order o ON o.shop_id = s.id
WHERE s.city_code = 'DL'; -- s 过滤后做构建表，o 无 shop_id 索引被迫全表扫描做探测表

-- 3. 阶段二（加索引走 INLJ）：为被驱动表连接列补建索引后，重跑上条 EXPLAIN 立刻切回索引嵌套循环
ALTER TABLE t_order ADD INDEX idx_shop_id (shop_id); -- 仅演示补索引效果，之后无需 Hash Join

-- 4. 阶段三（高并发最优解）：订单列表页读取冗余快照 shop_name，彻底消灭 JOIN！
EXPLAIN
SELECT id, amount, shop_name, create_time
FROM t_order
WHERE user_id = 10086
ORDER BY create_time DESC
LIMIT 20; -- 单表命中 idx_uid_ctime 倒序取 20 行，零 JOIN、零文件排序
```

把 3 种执行路径的核心指标拉到一张对照表里，差距一目了然：

```text
-- MySQL 8.0 / 8.4 LTS EXPLAIN 核心执行路径对照
阶段                    | 实际算法       | 驱动/被驱动扫描方式               | Extra 核心信号
------------------------|----------------|-----------------------------------|--------------------------------------
阶段一（无 shop_id 索引）| Hash Join      | s: ALL → o: ALL（百万行全扫）     | Using where; Using join buffer (hash join)
阶段二（加 shop_id 索引）| INLJ 嵌套循环  | s: ALL → o: ref (idx_shop_id)     | 无 join buffer，小表精准点查索引
阶段三（冗余 shop_name） | 单表直出无JOIN | o: ref (idx_uid_ctime)            | Backward index scan（20行毫秒直出！）
```

**闭环一目了然**：没索引时的 `Hash Join` 虽然吊打早年 5.7 的 BNL，但依然躲不开百万行全表扫描和 `256 KB` 内存溢盘风险；给被驱动表建好索引走 **INLJ** 是多表关联的底线；而对于高并发列表页的静态快照字段，适度反范式冗余直接把 `JOIN` 降维成单表索引扫描，稳定又省资源！

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，多表连接的底层武器库比 MySQL 更丰富，排查慢 `JOIN` 时牢记 **2 个核心差异与避坑点**：

1. **多出一个“归并连接”，认准 3 类树状算子**：MySQL 8.0 / 8.4 只有嵌套循环与 Hash Join，而达梦 DM8 除索引连接（**`#NEST LOOP INDEX JOIN2`**，配右表 `#SSEK2` 索引定位与 `#BLKUP2` 回表）和哈希连接（**`#HASH2 INNER JOIN` / `#HASH2 LEFT JOIN`**，由参数 `ENABLE_HASH_JOIN` 控制，默认 `1`）外，还原生支持 **归并连接（`#MERGE INNER JOIN3`）**——当两表连接列均已有序（如都走有序索引）时直接双路归并，内存占用比 Hash Join 更稳。
2. **严防 Hash 内存爆盘与统计过期**：达梦 Hash Join 内存受 `HJ_BUF_SIZE`（单连接缓存上限，常见默认 50 MB）与 `HJ_BUF_GLOBAL_SIZE`（全局总上限，常见默认 500 MB 或随系统内存自适应上调）约束。如果统计信息陈旧，优化器错把百万行大表当小表去建 Hash 表，轻则刷盘卡死、重则报内存不足！调优第一动作永远是更新统计信息，必要时再借助 Hint 纠偏：

```sql
-- 1. 达梦 DM8：查看 Hash Join 开关与内存上限参数（单位：MB）
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI
WHERE PARA_NAME IN ('ENABLE_HASH_JOIN', 'HJ_BUF_SIZE', 'HJ_BUF_GLOBAL_SIZE');

-- 2. 先更新统计信息防选错驱动表；若仍选错算法，可用 Hint 强制走索引连接或指定 Hash 构建表
CALL DBMS_STATS.GATHER_TABLE_STATS(USER, 'T_ORDER'); -- 保持行数估算准确
EXPLAIN SELECT /*+ USE_NL_WITH_INDEX(s, IDX_ORDER_SHOP_ID) */ o.id, s.shop_name
FROM t_shop s INNER JOIN t_order o ON o.shop_id = s.id WHERE s.city_code = 'DL';
-- 若走 HASH2 但构建表选反了，可用 /*+ SWAP_JOIN_INPUTS(s) */ 指定小表 s 做构建表
```

---

## 六、今日速记口诀与下篇预告

把今天的多表 `JOIN` 与表设计取舍浓缩成 4 句速记口诀：

1. **有索引走 INLJ，无索引 8.0/8.4 走 Hash Join**：早期 5.7 的 BNL 已在 8.0.20 移除；但 Hash Join 仍要全扫且 `join_buffer_size` 默认仅 256 KB，高并发连接列**必建索引**。
2. **高并发慎超 3 表 JOIN**：表越多优化器越易算错顺序，且拖累主库 CPU、锁死微服务拆库演进。
3. **快照展示敢冗余，高频易变别冗余**：店名、商品标题等下单快照大胆冗余免 JOIN；余额、库存等强一致数据坚决拆分查询 + 应用层拼装。
4. **达梦多看算子与缓存**：认准 `#NEST LOOP INDEX JOIN2`、`#HASH2` 与独有的 `#MERGE INNER JOIN3`，盯紧统计信息与 `HJ_BUF_SIZE`。

> 👉 **下篇预告**：前十一篇我们一直在强调“给关键列建索引”，可索引真是建得越多越好吗？把整张表的每个字段都加上索引会出什么大问题？下一篇 **《SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则》**，帮你建立一套真正经得起线上考验的建索引标准！
