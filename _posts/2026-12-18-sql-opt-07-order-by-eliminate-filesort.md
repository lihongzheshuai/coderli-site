---
layout: post
title: "SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序"
date: 2026-12-18 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-07-order-by-eliminate-filesort
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 7
tags: ["SQL", "MySQL", "数据库优化", "ORDER BY", "filesort", "达梦DM8"]
description: "加了 ORDER BY 后 EXPLAIN 亮起 Using filesort？本文拆解 MySQL 8.0/8.4 内存与磁盘排序代价，演示联合索引与降序索引消除排序的实战写法，附达梦 DM8 对照。"
---

填平上一篇 `WHERE` 索引失效坑后，小王刚上线“店铺订单按时间倒序列表”接口，数据库 CPU 又飙红了。他一跑 `EXPLAIN`：`type` 明明是漂亮的 `ref`、`key` 也命了索引，可最右边 `Extra` 列却挂着红灯——**`Using filesort`**！

为什么 `WHERE` 走了索引，加个 `ORDER BY` 还是慢？想象图书馆找书：按“分类 + 状态”目录很快抽出了 3 万本书，但读者要求**按出版时间从新到旧排好再递出来**。这批书在书架上压根没按时间码齐，管理员只能全抱到桌上重排——**小桌子放得下就在桌上排，放不下就得拆成一摞摞搬去仓库地板归并**。

今天花 6 分钟，拆清 `filesort` 底层代价，再用**联合索引与 MySQL 8.0/8.4 降序索引**做到“**顺着索引读出来就有序，彻底零排序**”。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 5 篇**：[SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门](https://www.coderli.com/sql-opt-05-explain-execution-plan-guide/)
> - **第 6 篇**：[SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）](https://www.coderli.com/sql-opt-06-eight-index-invalidation-traps/)
> - **第 7 篇（本文）**：SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序
> - **第 8 篇（预告）**：SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战
> - **第 9 篇（预告）**：SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法

<!--more-->

## 一、拆穿 `Using filesort`：真的一定写磁盘吗？

先破除最常见的字面误区：**`Using filesort`（文件排序，大白话就是借不到索引天然顺序，MySQL 被迫把筛出来的行额外重排一遍）虽带 `file`，但未必写磁盘！**

在 **MySQL 8.0 / 8.4 LTS** 中，触发 `filesort` 时会话会分配**排序缓冲区（`sort_buffer`，大白话就是临时用来给结果排队的内存工作台）**，上限由 **`sort_buffer_size`** 控制（默认 **`262144` 字节，即 256 KB**）。按数据量大小走两条路：

1. **装得下 → 内存排序**：待排序数据 ≤ `sort_buffer_size` 时，全部在内存中快排完成，不碰磁盘。MySQL 8.0/8.4 支持**按需增量分配**内存，并将变长列紧凑打包（`<sort_key, packed_additional_fields>`），比早期版本省内存得多。
2. **装不下 → 磁盘临时文件 + 多路归并**：一旦撑爆 `sort_buffer_size`，MySQL 只能分批在内存排好后写进 `tmpdir` 临时文件，最后执行**多路归并（External Merge Sort，大白话就是把多个有序小文件合并成一份全局有序结果）**，磁盘 I/O 与 CPU 双双暴涨！

> 💡 **MySQL 8.0 / 8.4 LTS 两个实用避坑点**：
> - **别照搬老教程调 `max_length_for_sort_data`**：早期 MySQL 5.7 常靠它切换排序模式，但 **MySQL 8.0.20 起它已废弃且不再起作用**（8.4 中同样无效）。
> - **怎么确认是否落盘？** 执行 `SHOW GLOBAL STATUS LIKE 'Sort_merge_passes';`，数值持续增长即表示正频繁落盘归并。此外，`ORDER BY col LIMIT 10` 这类小 `LIMIT` 在内存够用时会走**优先队列（堆排序，只维护前 10 名榜单）**，代价小很多。

有人想把 `sort_buffer_size` 全局调到 64 MB 省事——**千万别！** 它是会话级上限，高并发下数百连接同时排序极易吃光内存触发 OOM。**治本之道只有一条：靠联合索引，压根不排！**

---

## 二、联合索引“有序扫描零排序”的 3 条铁律

为什么联合索引能免排序？看联合索引 **`(shop_id, status, create_time)`** 的 B+ 树叶子节点排布：

```text
-- 联合索引 (shop_id, status, create_time) 叶子节点顺序示意
(201, 0, '2026-12-17 09:00')
(201, 1, '2026-12-17 10:00')  ◀─┐ shop_id=201 且 status=1 的行紧密相邻，
(201, 1, '2026-12-17 11:30')    │ 内部天然按 create_time 从小到大排好！
(201, 1, '2026-12-18 08:15')  ◀─┘ 顺着扫或倒着扫，拿出来直接返回，零排序。
(201, 2, '2026-12-16 18:00')
```

前缀 `shop_id` 与 `status` 被等值条件钉死后，切片内所有行天然按 `create_time` 排好队。落地记牢 **3 条铁律**：

1. **铁律 1：`WHERE` 等值列放前面，`ORDER BY` 排序列紧随其后**
   - `WHERE shop_id = 201 AND status = 1 ORDER BY create_time` 严格遵循最左前缀，直接零排序。
   - **反例**：跳过中间列（`WHERE shop_id = 201 ORDER BY create_time`），或 `WHERE` 用索引 A、`ORDER BY` 用索引 B，都会退回 `Using filesort`。
2. **铁律 2：范围条件会打断后续列的全局有序性**
   - `WHERE shop_id = 201 AND status IN (1, 2) ORDER BY create_time` 中，`status=1` 和 `status=2` 各自内部有序，但合在一起**全局乱序**，必出 `filesort`；`>`、`<`、`BETWEEN` 后接其他列排序同理。
   - **唯一例外**：**范围列和排序列是同一列**（如 `WHERE shop_id = 201 AND create_time >= '2026-12-17' ORDER BY create_time`），区间内依然单调有序，**0 排序**！
3. **铁律 3：别被 `SELECT *` 大量回表劝退优化器**
   - 若命中十几万行还要每行回表，优化器往往宁愿全扫 + `filesort`。**只查必要列达成覆盖索引**，或配 **`LIMIT`** 控制返回行数，才能稳稳走有序索引。

把联合索引 `(shop_id, status, create_time)` 上最常见的 5 种写法放进一张速查表，以后扫一眼就能秒判：

| 查询写法（索引 `(shop_id, status, create_time)`） | 是否消除 `filesort` | 原因一句话拆解 |
| --- | --- | --- |
| `WHERE shop_id = 201 AND status = 1 ORDER BY create_time` | ✅ 消除 | 前缀全等值，切片内天然有序 |
| `WHERE shop_id = 201 ORDER BY status, create_time` | ✅ 消除 | 严格连续衔接最左前缀 |
| `WHERE shop_id = 201 AND status > 0 ORDER BY create_time` | ❌ 触发 | `status` 范围查打断后续有序性 |
| `WHERE shop_id = 201 AND status > 0 ORDER BY status` | ✅ 消除 | 范围列与排序列是同一列 |
| `WHERE shop_id = 201 ORDER BY create_time` | ❌ 触发 | 跳过中间列 `status`，破坏最左前缀 |

---

## 三、同向倒序与 `ASC` / `DESC` 混排：MySQL 8.0 / 8.4 降序索引

索引默认升序存储，遇到倒序或混排怎么办？分两种情况一眼判断：

- **同向全倒序（如 `ORDER BY create_time DESC`）→ 无需改索引！**
  InnoDB 叶子节点由**双向链表**串连，升序索引从后往前倒着读即可。MySQL 8.0/8.4 的 `EXPLAIN` 会显示 **`Backward index scan`（反向索引扫描）**，同样 **0 `filesort`**。
- **异向混排（如 `ORDER BY priority DESC, create_time ASC`）→ 上降序索引！**
  在全升序索引 `(shop_id, priority, create_time)` 上，顺扫是 `(ASC, ASC)`、倒扫是 `(DESC, DESC)`，怎么扫都凑不出“一降一升”。早期 MySQL 5.7 虽允许建索引写 `DESC` 却会默默忽略（早期 5.7 历史行为，8.0 起已替换）；**MySQL 8.0 / 8.4 LTS 的 InnoDB 已原生支持降序索引（Descending Index，真正按降序存键值）**！直接建 **`(shop_id, priority DESC, create_time ASC)`**，即可正向扫描彻底消除 `filesort`（相反方向 `(ASC, DESC)` 也可通过反向扫描匹配）。

---

## 四、SQL 与 `EXPLAIN` 实测对照闭环

在千万行订单表 `t_order` 上，用 4 条 SQL 一次验明效果：

```sql
-- 1. 建表：并列准备筛选索引、全升序联合索引与 MySQL 8.0/8.4 降序混合索引
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付 2已完成',
    priority TINYINT NOT NULL DEFAULT 1 COMMENT '优先级：越大越紧急',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    order_no VARCHAR(32) NOT NULL COMMENT '订单号',
    PRIMARY KEY (id),
    KEY idx_shop_st (shop_id, status),                                 -- 仅覆盖 WHERE
    KEY idx_shop_st_ct (shop_id, status, create_time),                 -- WHERE 等值 + 同向排序
    KEY idx_shop_pr_ct_asc (shop_id, priority, create_time),           -- 全升序（不匹配混排）
    KEY idx_shop_prD_ctA (shop_id, priority DESC, create_time ASC)     -- MySQL 8.0/8.4 降序混排索引
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='电商订单表（1000万行）';

-- SQL1（踩坑）：仅走 idx_shop_st，结果按时间乱序 -> Using filesort
EXPLAIN SELECT id, order_no, create_time FROM t_order FORCE INDEX (idx_shop_st)
WHERE shop_id = 201 AND status = 1 ORDER BY create_time DESC LIMIT 20;

-- SQL2（消除排序）：命中 idx_shop_st_ct，倒扫 20 行即停 -> Backward index scan
EXPLAIN SELECT id, order_no, create_time FROM t_order
WHERE shop_id = 201 AND status = 1 ORDER BY create_time DESC LIMIT 20;

-- SQL3（混排踩坑）：一降一升落在全升序索引上 -> 再次触发 Using filesort
EXPLAIN SELECT id, priority, create_time FROM t_order FORCE INDEX (idx_shop_pr_ct_asc)
WHERE shop_id = 201 ORDER BY priority DESC, create_time ASC LIMIT 20;

-- SQL4（降序闭环）：命中 idx_shop_prD_ctA -> 正向覆盖零排序
EXPLAIN SELECT id, priority, create_time FROM t_order
WHERE shop_id = 201 ORDER BY priority DESC, create_time ASC LIMIT 20;
```

`EXPLAIN` 核心列对照一目了然：

```text
-- MySQL 8.0 / 8.4 LTS EXPLAIN 核心列对照
场景            | type | key                | rows | Extra
----------------|------|--------------------|------|-------------------------------------
SQL1 缺排序列   | ref  | idx_shop_st        | 8500 | Using filesort（捞8500行重排）
SQL2 联合索引   | ref  | idx_shop_st_ct     | 8500 | Backward index scan（零排序，20行停）
SQL3 全升序混排 | ref  | idx_shop_pr_ct_asc | 9200 | Using index; Using filesort（重排）
SQL4 降序索引   | ref  | idx_shop_prD_ctA   | 9200 | Using index（正向零排序 + 0 回表）
```

SQL2 与 SQL4 虽预估分区有数千行，但顺着有序索引读满 `LIMIT 20` 就会立刻收手，真实耗时从百毫秒压到 1 毫秒内！

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，用联合索引消除排序的核心思路与 MySQL 完全相通，但生产排查与信创迁移时有 3 个极易踩坑的差异务必吃透：

1. **盯紧 `#SORT3` 操作符，用 `AUTOTRACE` 直看内存与落盘**：达梦树状执行计划中显式排序叫 **`#SORT3`**（对应 `Using filesort`）。默认新排序机制（`SORT_FLAG = 1`）由全局上限 **`SORT_BUF_GLOBAL_SIZE`**（缺省 `1000` MB）和分片 **`SORT_BLK_SIZE`**（缺省 `1` MB）管控（旧机制 `SORT_FLAG = 0` 看 `SORT_BUF_SIZE`，缺省 `20` MB），超限就会写盘落入临时表空间；用 `SET AUTOTRACE TRACEONLY` 可直接读出 `#SORT3` 的 `MEM_USED` 与 `DISK_USED`。建好对应方向联合索引后 `#SORT3` 会彻底消失；若带 `LIMIT`/`TOP` 分页，开启 **`TOP_ORDER_OPT_FLAG = 1`**（或加 `/*+ TOP_ORDER_OPT_FLAG(1) */` Hint）还能进化为 **`#TOPN2`** 提前截断，不必全量扫描。
2. **原生支持降序混合索引**：达梦同样支持 `(shop_id, priority DESC, create_time ASC)`，索引方向匹配后计划直接变为正向 `#SSEK2`（`scan_type(ASC)`），干净消掉 `#SORT3`。
3. **【高危迁移大坑】`DESC` 排序时 `NULL` 位置与 MySQL 截然相反！** MySQL 把 `NULL` 当最小值，`DESC` 时 `NULL` 排在末尾；**达梦 DM8 默认无论 `ASC` 还是 `DESC` 全都是 `NULLS FIRST`**——降序查最新支付订单时，未支付的 `NULL` 行会整批顶在第一页最前面！更隐蔽的是，`dm.ini` 参数 `ORDER_BY_NULLS_FLAG = 1` **只对 `ASC` 生效、对 `DESC` 无效**。由于 MySQL 8.0/8.4 不支持 `NULLS LAST` 语法，跨库最稳妥的设计是把排序列设为 **`NOT NULL`**；若业务确需留空，达梦侧 SQL 必须显式写 **`NULLS LAST`**。

```sql
-- 1. 达梦 DM8：查看排序缓冲区与 TOP 排序优化核心参数
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI
WHERE PARA_NAME IN ('SORT_FLAG', 'SORT_BUF_SIZE', 'SORT_BUF_GLOBAL_SIZE', 'TOP_ORDER_OPT_FLAG');

-- 2. 建匹配混排方向的联合索引，消掉执行计划中的 #SORT3
CREATE INDEX idx_dm_shop_prD_ctA ON t_order(shop_id, priority DESC, create_time ASC);

-- 3. 核对计划已无 #SORT3；若排序列允许为 NULL，降序务必显式声明 NULLS LAST
EXPLAIN SELECT id, priority, create_time
FROM t_order WHERE shop_id = 201
ORDER BY priority DESC NULLS LAST, create_time ASC LIMIT 20;
```

---

## 六、今日速记口诀与下篇预告

把今天消除 `Using filesort` 的核心心法压成 4 句口诀：

1. **见 `filesort` 别急着调大内存**：默认 `sort_buffer_size` 仅 256 KB，超限即落盘多路归并；治本靠索引免排序。
2. **等值在前、排序在后**：`WHERE` 等值列放联合索引左侧、`ORDER BY` 紧随其后；避开中间列范围查打断有序性，防 `SELECT *` 回表劝退优化器。
3. **同向倒扫、混排建降序**：全 `DESC` 靠 `Backward index scan` 零排序；`ASC`/`DESC` 混排直接用 MySQL 8.0/8.4 降序索引。
4. **达梦消 `#SORT3` 严防 `NULL` 顶格**：DM8 降序默认 `NULLS FIRST` 且 `ORDER_BY_NULLS_FLAG` 不管 `DESC`，排序列尽量 `NOT NULL` 或显式加 `NULLS LAST`。

> 👉 **下篇预告**：搞定 `ORDER BY`，报表接口另一大常客紧随其后——为什么 `GROUP BY` 动辄亮出 `Using temporary`？争论了十年的 `COUNT(*)`、`COUNT(1)`、`COUNT(字段)` 到底谁更快？下一篇 **《SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战》**，带你一次终结争论、打通聚合提速！
