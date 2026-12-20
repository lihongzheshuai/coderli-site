---
layout: post
title: "SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法"
date: 2026-12-20 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-09-deep-pagination-optimization
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 9
tags: ["SQL", "MySQL", "数据库优化", "深分页", "LIMIT", "达梦DM8"]
description: "为什么翻第 1 页只要 2 毫秒，LIMIT 1000000, 20 却卡成 5 秒？本文拆解深分页百万次回表与乱序陷阱，用实测 SQL 讲透覆盖索引延迟关联与游标分页两种根治法，附达梦 DM8 对照避坑。"
---

运营后台刚上线“历史订单明细”列表，点开第 1 页（`LIMIT 0, 20`）只要 2 毫秒。结果上线当天，运营在页码框里敲了个 `50001`（`LIMIT 1000000, 20`），页面转圈足足卡了 5 秒，还把数据库 CPU 拉满！

用图书馆找书一秒看懂背后的荒唐事：想借按出版时间倒排的第 1,000,001 到 1,000,020 本书，正常人会顺着薄薄的**目录卡片**数过 100 万张，最后只去书架抱那 20 本。但传统 `SELECT * ... LIMIT 1000000, 20` 像个死脑筋管理员：每翻一张卡片，就把对应的厚书**真从书架抱到桌上**；抱满 1,000,020 本后，哗啦把前 100 万本**全扔回推车**，只递给你最后 20 本——拖垮数据库的，全是被扔掉的那 100 万本！

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，拆解深分页变慢的根源，并手把手落地**延迟关联**与**游标分页**两种根治法。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 7 篇**：[SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序](https://www.coderli.com/sql-opt-07-order-by-eliminate-filesort/)
> - **第 8 篇**：[SQL 与数据库优化（八）：GROUP BY 与 COUNT(*)、COUNT(1)、COUNT(字段) 底层差异与聚合提速实战](https://www.coderli.com/sql-opt-08-group-by-and-count-optimization/)
> - **第 9 篇（本文）**：SQL 与数据库优化（九）：深分页 LIMIT 1000000, 20 为什么越翻越慢？延迟关联与游标分页两种根治法
> - **第 10 篇（预告）**：SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？
> - **第 11 篇（预告）**：SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍

<!--more-->

## 一、`LIMIT 1000000, 20` 为什么越翻越慢？

看这条后台最常见的分页 SQL（表上有联合索引 `idx_st_ct(status, create_time)`）：

```sql
-- 典型深分页：看似只取 20 行，实则暗藏百万次回表灾难
SELECT * FROM t_order
WHERE status = 1
ORDER BY create_time DESC, id DESC
LIMIT 1000000, 20;
```

很多同学以为：“我已经建了联合索引，也按索引有序读了，怎么还这么慢？”原因出在**两层性能黑洞**：

1. **百万次无效回表（最大元凶）**：在 InnoDB 里，二级索引 `idx_st_ct` 的叶子节点只存了 `(status, create_time, 主键 id)`，并没有 `SELECT *` 要的金额、收货地址、备注等字段。数据库必须一边顺着索引扫描，一边拿着主键 `id` 反复跑去**聚簇索引**（按主键存放整行数据的主树）里捞完整行——这个动作叫**回表**。由于 `OFFSET` 是 100 万，执行器老老实实**回表捞出 1,000,020 条完整数据**交给 Server 层，Server 层数完前 100 万条后直接**全部丢弃**！一百万次随机磁盘 I/O，全打了水漂。
2. **代价超标触发“退化全表扫”**：MySQL 8.0 / 8.4 的优化器很精明，它一算账发现“走索引做 100 万次随机回表，比顺序扫完整张表还贵”，干脆直接**放弃二级索引**，退化为 `type = ALL` 全表扫描 + `Using filesort`（文件排序，数据量大时甚至溢出到磁盘临时文件），查询瞬间从毫秒跌到秒级！

> 💡 **顺手避开 2 个高频暗坑（MySQL 8.0 / 8.4 官方规范）**：
> - **排序列有重复值必须补唯一主键**：若多笔订单 `create_time` 相同，只写 `ORDER BY create_time DESC LIMIT ...` 时，MySQL 8.4 官方手册明确指出：相同排序键的行返回顺序**不确定**，不同页码可能切换执行计划，导致翻页时**重复出现或漏掉数据**。务必写成 `ORDER BY create_time DESC, id DESC` 锁定确定顺序。
> - **别再用 `SQL_CALC_FOUND_ROWS` 顺手算总数**：老教程常把它配 `FOUND_ROWS()` 来一次查出总条数，但该语法自 **MySQL 8.0.17 起已正式弃用**（8.4 仍标为 deprecated 且计划未来移除），还会迫使数据库放弃早停，性能比单独发一条 `COUNT(*)` 更差。

---

## 二、根治法一：覆盖索引 + 延迟关联（适合后台跳页）

既然慢在“白白回表 100 万次”，优化思路顺理成章：**把“定位目标页的 20 个主键”和“回表取整行详情”拆成两步走**，专业上叫**延迟关联（Deferred Join，大白话就是先在瘦小的目录里挑出最终要的那 20 个编号，最后才回主表搬这 20 行完整数据）**。

具体怎么生效？
- **第一步（子查询零回表）**：子查询只写 `SELECT id FROM t_order WHERE status = 1 ORDER BY create_time DESC, id DESC LIMIT 1000000, 20`。因为 InnoDB 二级索引 `idx_st_ct(status, create_time)` 的叶子节点**天然附带主键 `id`**，单查 `id` 完全命中**覆盖索引（`Using index`，即所需列全在索引树里，一次表都不用回）**！顺序扫过 100 万条极瘦的索引项，通常几十毫秒就能挑出那 20 个 `id`。
- **第二步（主查询只回表 20 次）**：外层主表 `t_order` 与这 20 个 `id` 做 `INNER JOIN`，用主键直接走聚簇索引精准点查 20 次拿到完整字段——**回表次数从 1,000,020 次骤降到 20 次，暴减 5 万倍！**

**适用边界**：完美兼容后台管理系统“直接跳到第 500 页”的交互；但当偏移量继续涨到千万级时，光是在二级索引上空数 1,000 万个节点也会耗时数百毫秒，这时就需要更彻底的第二招。

---

## 三、根治法二：游标分页 / 书签分页（适合 App 信息流与导出）

你读一本 1,000 页的小说，绝不会每天从第 1 页重新往后翻到第 500 页，而是**在昨晚读完的那一行夹张书签**，今天直接从书签后继续看 20 行！

数据库里把这种技巧叫做**游标分页 / 书签分页（Keyset / Seek Pagination，大白话就是彻底扔掉 `OFFSET`，用上一页最后一条数据的排序值作为 `WHERE` 起点，每次只取 `LIMIT 20`）**：

1. **单列主键排序（最简单）**：上一页最后一条 `id = 850000`，下一页直接查 `WHERE id < 850000 ORDER BY id DESC LIMIT 20`。MySQL 借 B+ 树直接跳到 `850000` 的位置，顺着叶子链表往后读 **20 行**就收工——**第 1 页和第 50 万页耗时完全一样，稳定在 1~2 毫秒！**
2. **多列组合排序（如按时间倒序 + 主键兜底）**：前端记录上一页最后一条的 `(last_time, last_id)`，下一页用显式展开条件精准定位：
   ```sql
   -- 显式展开条件：既不漏掉同一秒的剩余订单，又能吃满联合索引
   WHERE status = 1
     AND (create_time < '2026-12-01 10:00:00'
          OR (create_time = '2026-12-01 10:00:00' AND id < 850000))
   ORDER BY create_time DESC, id DESC
   LIMIT 20;
   ```
   > 🔍 **避坑细节（MySQL 8.4 官方实测）**：很多开发者喜欢写成简写行值构造器 `WHERE status = 1 AND (create_time, id) < (?, ?)`。但 **MySQL 8.4 手册 §10.2.1.22** 专门提醒：把等值列 `status = 1` 与行值构造器 `(create_time, id) < (?, ?)` 混用时，行值构造器未覆盖索引前缀，优化器容易退化为**只用到 `status` 一列**！改写成上面标准的 `OR` 展开形式，MySQL 8.0 / 8.4 就能通过 `range` 扫描稳稳吃满联合索引全部列。

**一张选型表直接拍板**：

| 方案 | 是否支持任意跳页 | 百万偏移耗时 | 典型业务场景 |
| --- | --- | --- | --- |
| 传统 `LIMIT M, N` | 支持 | 3~6 秒（极易拖垮库） | 仅限前几十页的小表查询 |
| **延迟关联** | ✅ 支持跳页 | 几十~百毫秒级 | 运营后台、财务对账等需跳页列表 |
| **游标分页** | ❌ 仅上一页/下一页 | **恒定 1~2 毫秒** | App 信息流、评论下拉、大表批量导出 |
| **业务限页（兜底）** | 限制最大页码 | 彻底杜绝深偏移 | 电商/后台限制最多翻 100 页，引导加筛选条件 |

---

## 四、SQL 改写与 `EXPLAIN` 实测闭环

我们在 200 万行订单表 `t_order` 上，把**慢写法、延迟关联、游标分页**放在一起做实测对照：

```sql
-- 1. 建表：联合索引 (status, create_time) 叶子天然附带主键 id
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付 2已完成',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    create_time DATETIME NOT NULL COMMENT '下单时间',
    remark VARCHAR(200) DEFAULT NULL COMMENT '买家备注',
    PRIMARY KEY (id),
    KEY idx_st_ct (status, create_time) -- 支撑按状态过滤 + 下单时间有序扫描
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='订单表';

-- 2. 踩坑原 SQL：需回表 1000020 次（或被优化器放弃索引改为全表扫 + filesort）
EXPLAIN SELECT * FROM t_order
WHERE status = 1
ORDER BY create_time DESC, id DESC
LIMIT 1000000, 20;

-- 3. 根治法一（延迟关联）：子查询覆盖索引零回表取 20 个 id，外层仅回表 20 次
EXPLAIN SELECT t.*
FROM t_order t
INNER JOIN (
    SELECT id FROM t_order
    WHERE status = 1
    ORDER BY create_time DESC, id DESC
    LIMIT 1000000, 20
) tmp ON t.id = tmp.id
ORDER BY t.create_time DESC, t.id DESC; -- 外层仅排 20 行，确保返回顺序严格一致

-- 4. 根治法二（游标分页）：带入上一页末尾锚点，零 OFFSET 直定位，只扫 20 行
EXPLAIN SELECT * FROM t_order
WHERE status = 1
  AND (create_time < '2026-12-01 10:00:00'
       OR (create_time = '2026-12-01 10:00:00' AND id < 850000))
ORDER BY create_time DESC, id DESC
LIMIT 20;
```

查看三者的 `EXPLAIN` 核心列差异，高下立判：

```text
-- MySQL 8.0 / 8.4 LTS EXPLAIN 核心执行路径对照
写法          | 表/步骤        | type   | key       | Extra
--------------|----------------|--------|-----------|---------------------------------------------
原深分页 SQL  | t_order        | ALL    | NULL      | Using where; Using filesort（放弃索引退化全扫）
延迟关联      | tmp (子查询)   | ref    | idx_st_ct | Backward index scan; Using index（零回表）
              | t (外层主表)   | eq_ref | PRIMARY   | NULL（仅按主键精准回表 20 次！）
游标分页      | t_order        | range  | idx_st_ct | Using index condition; Backward index scan（仅扫 20 行）
```

> 📌 细心的读者可能注意到了 `Backward index scan`（反向索引扫描）：这是 MySQL 8.0 / 8.4 对 `DESC` 倒序读升序索引的标准标注，依然是纯顺序走索引、**没有 `Using filesort`**。

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，深分页调优思路相通，但底层存储有 **2 处极易踩雷的差异**：

1. **照搬 MySQL 的 `SELECT id` 延迟关联会失效！** 达梦同时兼容 `LIMIT M, N`、`OFFSET ... FETCH NEXT`、`TOP`、`ROWNUM` 四种分页语法，底层统一转为 **`#TOPN2`** 算子（用 `ROWNUM` 时切记它先于 `ORDER BY` 分配，必须多套一层子查询先排序再截取）。**最大差异在聚簇机制**：达梦默认参数 **`PK_WITH_CLUSTER = 0`**，普通 `PRIMARY KEY` 为非聚集主键，表默认按隐藏伪列 **`ROWID`** 聚簇，二级索引叶子只存 **`(索引列, ROWID)`**，**并不自带主键 `id`**！把 MySQL 的 `SELECT id` 延迟关联直接迁到达梦且索引没含 `id` 时，子查询仍会触发百万次 **`#BLKUP2`（回表）**。
   - **达梦根治法**：不改索引时，子查询只查伪列 **`ROWID`**（零回表）且只按索引列排序，外层 `ON t.ROWID = tmp.rid` 走 **`#CSEK2`** 聚簇定位取 20 行；若跨库统一需要 `ORDER BY create_time DESC, id DESC` 稳序，建索引时显式把 `id` 放进末尾 `(status, create_time, id)` 实现真覆盖。
2. **善用 `TOP_ORDER_OPT_FLAG` 消掉 `#SORT3`**：当 `ORDER BY + LIMIT` 仍走全表扫 + `#SORT3` 时，检查动态参数 **`TOP_ORDER_OPT_FLAG`**（新版 DM8 缺省为 `69`，老版缺省为 `0`），刷新统计信息后必要时可加 `/*+ TOP_ORDER_OPT_FLAG(2) */` 提示走索引消排序。

```sql
-- 1. 达梦 DM8：检查主键聚簇与 TOP 排序优化参数
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI
WHERE PARA_NAME IN ('PK_WITH_CLUSTER', 'TOP_ORDER_OPT_FLAG');

-- 2. 达梦延迟关联方案 A（不改原索引）：子查询取伪列 ROWID 避开百万次 #BLKUP2
EXPLAIN SELECT /*+ TOP_ORDER_OPT_FLAG(2) */ t.*
FROM t_order t
INNER JOIN (
    SELECT ROWID AS rid FROM t_order
    WHERE status = 1 ORDER BY create_time DESC LIMIT 1000000, 20
) tmp ON t.ROWID = tmp.rid
ORDER BY t.create_time DESC, t.id DESC;

-- 3. 达梦方案 B（跨库统一稳序）：把 id 显式加入联合索引，兼容延迟关联与游标分页
CREATE INDEX idx_dm_st_ct_id ON t_order(status, create_time, id);
CALL DBMS_STATS.GATHER_TABLE_STATS(USER, 'T_ORDER'); -- 刷新统计信息确保走 #SSEK2
```

---

## 六、今日速记口诀与下篇预告

把深分页根治心法压成 4 句速记口诀：

1. **深分页慢在白回表**：`LIMIT M, N` 会捞出 `M + N` 行再扔掉前 `M` 行，翻得越深越易退化全表扫。
2. **后台跳页用延迟关联**：子查询走覆盖索引先拿 `id`，外层再 `INNER JOIN` 只回表最后 20 行。
3. **信息流首选游标分页**：拿上一页末尾锚点做 `WHERE` 定位，扔掉 `OFFSET`，第 1 页和第 50 万页一样快；排序列有重复务必补 `id` 防乱序。
4. **达梦延迟关联看 `ROWID`**：默认 `PK_WITH_CLUSTER = 0` 下二级索引不含 `id`，改取 `ROWID` 或扩覆盖索引，避开百万次 `#BLKUP2`。

> 👉 **下篇预告**：单表的索引、排序、聚合、分页已经全线通关，明天进入多表查询战场！同样是查“下过单的活跃用户”，有人写 `IN`，有人写 `EXISTS`，还有人写 `JOIN`，性能竟然能差出十倍？下一篇 **《SQL 与数据库优化（十）：IN、EXISTS 与子查询改写——为什么“小表驱动大表”能让查询快十倍？》**，用大白话带你彻底吃透子查询优化！
