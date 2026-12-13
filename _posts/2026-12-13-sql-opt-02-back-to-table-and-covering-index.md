---
layout: post
title: "SQL 与数据库优化（二）：什么是回表与覆盖索引？为什么老司机总提醒尽量别写 SELECT *"
date: 2026-12-13 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-02-back-to-table-and-covering-index
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 2
tags: ["SQL", "MySQL", "达梦DM8", "数据库优化", "覆盖索引", "回表"]
description: "同样命中索引，为何 SELECT * 查 5,000 笔订单仍要几百毫秒？本文讲透 InnoDB 回表与随机 I/O 成本、覆盖索引（Using index）提速闭环，并对照达梦 DM8 的 BLKUP2 避坑要点。"
---

上一篇我们给千万行订单表补建索引后，按订单号查 1 条数据立刻降到了 2 毫秒。可今天线上又冒出个反直觉的怪事：订单表明明给 `user_id` 建了普通索引，但某个采购大客户打开“历史订单列表”查自己名下 5,000 笔订单时，`SELECT * FROM t_order WHERE user_id = 10086` 居然卡了 600 多毫秒。

老司机看了一眼，只做了两处小改动：把 `SELECT *` 换成列表页真正展示的 4 个字段，并顺手调整了索引结构。再次查询，耗时直接掉到 **8 毫秒**！

明明两条 SQL 都命中了索引，凭什么快出几十倍？今天花 6 分钟，把 **回表**、**覆盖索引** 以及老司机苦口婆心劝你少写 `SELECT *` 的底层逻辑一次吃透。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 1 篇**：[SQL 与数据库优化（一）：为什么千万行表查一条数据只要几毫秒？从书本目录看懂 B+ 树与聚簇索引](https://www.coderli.com/sql-opt-01-bplus-tree-and-clustered-index/)
> - **第 2 篇（本文）**：SQL 与数据库优化（二）：什么是回表与覆盖索引？为什么老司机总提醒尽量别写 SELECT *
> - **第 3 篇（预告）**：SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？
> - **第 4 篇（预告）**：SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？

<!--more-->

## 一、慢 SQL 现场：命中了索引，为什么还是慢？

先回忆上一篇的结论：在 MySQL 8.0 默认的 InnoDB 引擎里，数据分两类树存放——**聚簇索引**（主键树）的叶子节点存着整行完整数据；而普通**二级索引**（如 `idx_user_id`）的叶子节点为了省空间，**只存“索引列的值 + 主键 ID”**。

把它换算成去图书馆找书的场景，一秒就能看明白：

假设你要查“作者是张三的 50 本书”。前台有一盒按作者排好序的**索引卡片**（二级索引），每张卡片上只写了两行字：`作者名 + 书架编号`（对应 `user_id + id`）。

- 如果你只想知道这 50 本书的编号，翻完这 50 张紧挨着的卡片就能直接走人；
- 但如果你写了 `SELECT *`（相当于喊了一句“把这 50 本书的封面、定价、整本备注全给我抱出来”），索引卡片上根本没印这些信息！管理员只能先抄下 50 个书架编号，再拿着编号一趟趟跑去主书架把 50 本厚书全搬出来。

数据库里这个“先查二级索引拿主键 `id`，再拿着 `id` 回到聚簇索引树里捞出整行数据”的二次折返动作，就叫 **回表（Back to Table，大白话就是一棵树没拿齐数据，被迫再跑第二棵主键树补货）**。

看到这里你可能会问：不就是多查一棵树吗，为什么查 1 笔订单感觉不到慢，查 5,000 笔订单就卡到 600 毫秒？真正致命的不是“跑两趟”，而是**回表会触发海量随机 I/O**：

1. **扫二级索引很快（顺序 I/O，大白话就是顺着相邻页面连续往后翻）**：在 `idx_user_id` 树里，同一个 `user_id = 10086` 的 5,000 条索引项紧挨在一起，顺着叶子链表读几个连续数据页就扫完了。
2. **回表取整行极慢（随机 I/O，大白话就是东翻一页、西翻一页来回跳转）**：这 5,000 笔订单是客户过去一年零散下的单，主键 `id` 可能是 `102`、`85410`、`392011` 等离散值，散落在聚簇索引上千个完全不相邻的数据页里。每回表 1 次，数据库就得重新顺着主键树走一遍去读一个离散页，5,000 次离散读盘叠加起来，耗时瞬间飙升。
3. **更糟的连锁反应**：如果一个普通索引命中了整张表较大比例的行（常见如 20%～30% 以上），MySQL 优化器一算账——“回表做几十万次随机读，比我直接顺序扫整张表还慢！”——就会干脆**放弃二级索引，退回全表扫描**。

---

## 二、一招砍掉回表：什么是覆盖索引？

顺着刚才的图书馆类比，解法其实呼之欲出：既然慢是因为索引卡片上少印了几个关键字段，迫使管理员跑了 5,000 趟主书架，那如果**把订单列表最常看的“订单号、金额、状态”顺手一起印在索引卡片上**呢？

管理员翻完那几张紧挨着的索引卡片，发现你要的字段全齐了，直接交差收工，主书架一趟都不用去！

这就是 **覆盖索引（Covering Index，大白话就是你查的、筛选的所有列都已经被同一棵索引树“包圆”了，读完索引直接返回结果，0 次回表）**。需要强调的是，覆盖索引并不是一种新的索引类型，而是**查询列刚好被某棵索引完全包含时触发的一种高效执行策略**。

两条路径一对比，差距肉眼可见：

```text
# 路线 A：SELECT * + 单列索引 idx_user_id（被迫回表）
idx_user_id 叶子页(user_id, id) ──拿到 5,000 个 id──▶ 跳转聚簇索引树 5,000 次(大量随机 I/O) ──▶ 拼出整行

# 路线 B：指定列 + 覆盖索引 idx_user_order_cover(user_id, order_no, amount, status)（0 回表）
idx_user_order_cover 叶子页(user_id, order_no, amount, status, id) ──所需列全齐──▶ 直接返回(Using index)
```

这里还有一个 MySQL 8.0 InnoDB 的**隐藏福利**：如上图路线 B 所示，因为 InnoDB 会自动把主键 `id` 追加到每一棵二级索引的叶子末尾（官方文档称作 Index Extensions），所以你**不需要把 `id` 显式写进联合索引**。甚至在只建了单列索引 `idx_user_id(user_id)` 时，执行 `SELECT id, user_id FROM t_order WHERE user_id = 10086`，就已经天然触发了覆盖索引！

---

## 三、为什么老司机总提醒尽量别写 `SELECT *`？

弄懂回表与覆盖索引后，就能彻底明白为什么团队代码评审（Code Review）总把 `SELECT *` 列为头号禁令：

1. **直接废掉覆盖索引，强制触发回表（核心杀手）**：哪怕 DBA 精心建好了覆盖索引，只要业务代码图省事写了一句 `SELECT *`，就会把不在索引里的字段全要一遍，瞬间把“0 回表”打回“海量随机回表”。
2. **多搬无用大字段，挤爆内存与网络**：真实业务表里常有 `remark`（备注）、`shipping_addr`（收货地址）、`ext_json`（扩展 JSON）等宽字段。列表页压根不展示它们，写 `SELECT *` 却要把这些数据从硬盘读进数据库缓冲池，再通过网卡发给应用服务器，徒增延迟与 GC 压力。
3. **拖垮排序与分组性能**：如果 SQL 还带了 `ORDER BY`，`SELECT *` 会把无用列一并塞进排序缓冲区（`sort_buffer`），更容易撑满内存而退化为更慢的磁盘临时文件排序。
4. **埋下维护与安全隐患**：一旦表后续新增敏感字段（如手机号、风控标记），`SELECT *` 会毫无察觉地把多余字段一路查出来并透传到接口或日志中。

**不过也要守住工程边界，别走另一个极端**：覆盖索引不是让你把表里 15 个字段全塞进一棵超级大索引！索引越宽，占磁盘和内存越多、每页塞的索引项越少，而且每次 `INSERT`/`UPDATE` 都要同步维护它，写入性能会明显变差。

记住一条朴素的取舍原则：**只给高频列表查询、对账统计、存在性校验这类“返回字段少且短小”的场景建覆盖索引**；如果是“点进详情页按订单号查单条完整记录”，回表也就 1 次（1～2 毫秒），乖乖走普通索引回表反而最省空间、最划算。

---

## 四、SQL 实战闭环：改造索引与 `EXPLAIN` 对照验证

下面沿用上一篇的订单表（补上真实业务常见的收货地址与备注宽字段），在 MySQL 8.0（InnoDB）中用 3 组查询走完“发现回表 → 触发覆盖索引”的完整验证闭环。

```sql
-- 1. 建表：含典型宽字段，并先给 user_id 建最常见的普通单列索引
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID，聚簇索引键',
    order_no VARCHAR(32) NOT NULL COMMENT '业务订单号',
    user_id BIGINT UNSIGNED NOT NULL COMMENT '下单用户ID',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付',
    shipping_addr VARCHAR(255) NOT NULL DEFAULT '' COMMENT '收货地址（宽字段）',
    remark VARCHAR(500) NOT NULL DEFAULT '' COMMENT '订单备注（宽字段）',
    PRIMARY KEY (id),                      -- 聚簇索引：叶子存整行
    KEY idx_user_id (user_id)              -- 普通二级索引：叶子只存 (user_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电商订单表（模拟1000万行）';

-- 2. 优化前（反例）：写 SELECT *，命中 idx_user_id 后被迫对命中行逐条回表
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086;

-- 3. 隐藏福利验证：不改索引，只查 id 与 user_id（InnoDB 二级索引自带主键 id，直接覆盖）
EXPLAIN SELECT id, user_id FROM t_order WHERE user_id = 10086;

-- 4. 落地优化：用联合覆盖索引替换旧单列索引（无需重复写 id，InnoDB 会自动附带）
ALTER TABLE t_order
    DROP INDEX idx_user_id,
    ADD INDEX idx_user_order_cover (user_id, order_no, amount, status);

-- 5. 优化后（正例）：只查列表页必需的 4 列，彻底消除回表
EXPLAIN SELECT id, order_no, amount, status FROM t_order WHERE user_id = 10086;
```

重点盯紧 `EXPLAIN` 中的 **`Extra`（附加执行信息）** 列，三组查询对照如下：

```text
-- MySQL 8.0 EXPLAIN 核心列对照（假设 user_id = 10086 命中约 5,000 笔订单）
查询场景                     | type | key                  | rows  | Extra       | 是否回表 | 典型耗时
----------------------------|------|----------------------|-------|-------------|----------|----------
2. SELECT * + 单列索引       | ref  | idx_user_id          | 5000  | NULL        | 是(5000次)| ~600 ms
3. 只查 id,user_id + 单列索引| ref  | idx_user_id          | 5000  | Using index | 否(0次)  | ~5 ms
5. 指定 4 列 + 覆盖索引      | ref  | idx_user_order_cover | 5000  | Using index | 否(0次)  | ~8 ms
```

看懂这个结果就拿到了实战“验钞机”：**在 MySQL 8.0 的 `EXPLAIN` 里，只要 `Extra` 列出现 `Using index`，就说明 MySQL 只扫索引树就拿齐了全部数据、成功触发了覆盖索引，回表次数归零**！（小提示：后面第 4 篇还会遇到长得像的 `Using index condition`，那是索引下推，依然可能回表，别和 `Using index` 混淆。）

---

## 五、信创对照：达梦 DM8 的异同与避坑

在信创国产化切换到 **达梦数据库 DM8** 时，回表与覆盖索引的原理相通，但执行计划信号和默认存储细节有两个极易踩坑的差异：

1. **验真信号不是 `Using index`，而是树状计划里有没有 `BLKUP2`**
   达梦的 `EXPLAIN` 是自下而上阅读的树状计划。只要二级索引定位节点 **`SSEK2`**（二级索引范围/等值定位）上方挂着 **`BLKUP2`**（回表定位，大白话就是根据索引记录回基表捞非索引列），就说明发生了回表；一旦把 `SELECT *` 改成索引已覆盖的列，**`BLKUP2` 会从计划中直接消失**，只剩 `SSEK2`（或二级索引全扫 `SSCN`）。
2. **避坑：达梦二级索引默认不一定自带业务主键 `id`**
   在达梦 DM8 中，若 `PK_WITH_CLUSTER = 0`（官方手册默认配置，且对水平分区表无效）且建表未写 `CLUSTER PRIMARY KEY`，表默认按隐藏伪列 **`ROWID`** 聚集，普通二级索引叶子存的是 `(索引列, ROWID)`（回表节点显示 `use_clu_addr(0)`），而非 `(索引列, id)`。此时从 MySQL 迁过来的 `SELECT id FROM t_order WHERE user_id = 10086` **依然会触发 `BLKUP2` 回表**！避坑办法：建表显式声明 `CLUSTER PRIMARY KEY (id)`，或建覆盖索引时把 `id` 一并写入组合索引列。

```sql
-- 1. 达梦 DM8：查看走单列索引的 SELECT * 计划（会在 SSEK2 上方看到 BLKUP2 回表节点）
EXPLAIN SELECT * FROM t_order WHERE user_id = 10086;
-- 典型树状计划（自下而上读）：#BLKUP2 -> #SSEK2（use_clu_addr(0) 表示按 ROWID 回表）

-- 2. 达梦 DM8：若主键非聚集，建覆盖索引需把查询用到的 id 一并包含进去
CREATE INDEX idx_user_order_cover ON t_order(user_id, id, order_no, amount, status);

-- 3. 再查明确列名：执行计划中 BLKUP2 彻底消失，仅剩 #SSEK2，完成覆盖索引提速
EXPLAIN SELECT id, order_no, amount, status FROM t_order WHERE user_id = 10086;
```

---

## 六、今日速记口诀与下篇预告

把今天的核心知识点压成 4 句日常写 SQL 与看执行计划的口诀：

1. **回表怕多不怕少**：二级索引只存“索引列 + 主键”，查 1 条回表无所谓，查几千条回表会引发海量随机 I/O，甚至逼迫优化器弃用索引。
2. **覆盖认准 `Using index`**：查询所需列全在单棵索引树里就能 0 回表直出；InnoDB 二级索引天生自带主键 `id`，建联合覆盖索引不必重复加 `id`。
3. **少写 `SELECT *`，也别贪宽索引**：先按需列明字段，再仅为高频、少列的查询建覆盖索引，宽表详情查询保留单次回表更划算。
4. **达梦消回表盯 `BLKUP2`**：执行计划里 `SSEK2` 上方消失 `BLKUP2` 才算覆盖生效；非聚集主键表记得把 `id` 显式写进覆盖索引，别套用 InnoDB 惯性思维。

> 👉 **下篇预告**：今天我们把 4 个列放进联合索引 `(user_id, order_no, amount, status)` 成功消灭了回表。可如果明天业务新加了个查询，条件里**不传 `user_id`，直接按 `order_no` 或 `status` 查**，这棵联合索引还能用得上吗？为什么字段顺序摆错就会让索引彻底失效？下一篇 **《SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？》**，继续带你一步步拆透！
