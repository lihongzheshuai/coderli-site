---
layout: post
title: "SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？"
date: 2026-12-15 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-04-index-condition-pushdown-range
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 4
tags: ["SQL", "MySQL", "数据库优化", "索引下推", "范围查询", "达梦DM8"]
description: "联合索引 (a, b, c) 遇 WHERE a = 1 AND b > 5 AND c = 2，为何 c 用不到定位？本文讲透范围截断本质、等值前置改法与 MySQL 索引下推（ICP），并对照达梦 DM8 避坑要点。"
---

上一篇学完最左前缀法则，小王心里踏实了不少：建好三列联合索引 `idx_u_s_st (user_id, shop_id, status)`，只要不丢最左列、不跳中间列就稳了。

结果今天新需求一上线，他又犯了嘀咕。接口要查某用户“200 号之后店铺里的已支付订单”，SQL 按索引顺序写得整整齐齐：`WHERE user_id = 10086 AND shop_id > 200 AND status = 1`。可一跑 `EXPLAIN`，两个怪现象同时蹦了出来：

1. 三列总键长是 `8 + 4 + 1 = 13` 字节，`key_len` 却停在 **`12`**——最右边的 `status` 居然没参与索引定位！
2. `Extra` 列冒出一句 **`Using index condition`**——它和第 2 篇学的 `Using index` 长得那么像，是一回事吗？

今天花 6 分钟，把 **范围查询截断**、建索引“等值在前、范围在后”的治本法则，以及 MySQL 救场神技 **索引下推（ICP）** 一次讲透。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 2 篇**：[SQL 与数据库优化（二）：什么是回表与覆盖索引？为什么老司机总提醒尽量别写 SELECT *](https://www.coderli.com/sql-opt-02-back-to-table-and-covering-index/)
> - **第 3 篇**：[SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？](https://www.coderli.com/sql-opt-03-composite-index-leftmost-prefix/)
> - **第 4 篇（本文）**：SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？
> - **第 5 篇（预告）**：SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门
> - **第 6 篇（预告）**：SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）

<!--more-->

## 一、为什么 `b > 5` 之后，右边的 `c` 就“断电”了？

先借一本全校**「年级 → 总分 → 班级」**排序的成绩花名册（正好对应联合索引 `(a, b, c)`）来感受一下：全书先按年级分块，同年级里按总分从低到高排，只有总分完全相同的几个人才按班级排。

现在老师让你找**“高一年级、总分大于 600 分、且在 2 班的同学”**。翻到高一年级、找到 600 分的起点都没问题，可过了 600 分之后，601 分里有 1 班、2 班、3 班，602 分里又有 1 班、2 班、3 班……**2 班的同学散落在每一个分数段里，根本没有挤在一起**！

放回订单表的联合索引 `(user_id, shop_id, status)`，B+ 树叶子节点的真实排布一模一样：

```text
# 联合索引 (user_id, shop_id, status) 叶子局部排布示意
(10086,108,1) → (10086,201,0) → (10086,201,1) → (10086,205,0) → (10086,205,1) → (10086,310,0) → (10086,310,1)
                |______________________ shop_id > 200 的扫描区间 ______________________|
                ▲ shop_id 整体有序：201 → 201 → 205 → 205 → 310 → 310
                     ▲ status 整体乱序：0 → 1 → 0 → 1 → 0 → 1（反复锯齿，无法二分定位！）
```

把定位过程放慢镜头，步步有因果：

1. **第 1 列 `user_id = 10086`（等值）**：把范围钉死在 `10086` 这一整块里，块内的 `shop_id` 严格从小到大有序。
2. **第 2 列 `shop_id > 200`（范围）**：B+ 树迅速定位到第一个大于 `200` 的 `201`，再一路往后顺扫。但 `shop_id > 200` 横跨了 `201`、`205`、`310`……成百上千家不同店铺，并没有钉死某一个值。
3. **第 3 列 `status = 1`（被截断）**：虽然在 `shop_id = 201` 自己内部 `status` 按 `0, 1` 排着，但**放眼整个 `shop_id > 200` 区间，`status` 在 `0, 1, 0, 1...` 之间反复打转，彻底失去了全局有序性**！

既然 `status` 不再连续有序，B+ 树就无法像查词典一样直接圈出紧凑区间，只能在 `shop_id` 处停步。这就是 **范围查询截断（Range Cutoff，大白话就是联合索引中一旦某列用了范围条件，它右侧的列因不再全局有序，无法继续用来收窄 B+ 树的定位区间）**。

> 💡 **避坑提醒**：除了 `>`、`<`，像 `BETWEEN`、`LIKE 'abc%'` 以及 `>=`、`<=` 都会打断右侧列的全局有序性。哪怕写成 `shop_id >= 200 AND status = 1`，MySQL 顶多在左边界 `200` 处借力定位起点，越过 `200` 后 `status` 照样无序，依然逃不开范围截断。

看清原因，**治本解法**呼之欲出——**建联合索引时，等值列放前面，范围列放后面**！把 `(user_id, shop_id, status)` 调整为 **`(user_id, status, shop_id)`**（对应 `(a, c, b)`）：

```text
# 调整顺序后：(user_id, status, shop_id) 叶子排布
(10086,0,201) → (10086,0,205) → (10086,1,108) → (10086,1,201) → (10086,1,205) → (10086,1,310)
                                                |____ (10086,1,>200) 连续紧凑，3列全吃满 ____|
```

先用等值条件 `user_id = 10086` 和 `status = 1` 钉死前两层，落在 `(10086, 1)` 区块里的 `shop_id` 天然全局有序！B+ 树直接跳到 `(10086, 1, 201)` 往后顺扫，**一条无关的 `status = 0` 都不会碰到，三列 13 字节全部吃满**。

---

## 二、改不了索引顺序怎么办？揭秘救场神技：索引下推（ICP）

线上老表上的 `(user_id, shop_id, status)` 往往已被十几个老接口依赖，一时不好直接改顺序，也不想盲目多建索引拖慢写入。那遇到范围截断时，MySQL 只能硬扛吗？

MySQL 从 5.6 起（MySQL 8.0 默认开启 `optimizer_switch='index_condition_pushdown=on'`）引入了兜底优化——**索引下推（Index Condition Pushdown，简称 ICP，大白话就是把原本要回表取整行后才做的条件过滤，提前“下放”到索引层顺手筛掉，不合格的直接跳过不回表）**。

理解它只要分清 MySQL 的两班人马：**Server 层**（大管家，负责解析 SQL 与最终条件过滤）和 **InnoDB 存储引擎层**（仓库管理员，负责翻索引树、按主键回表取数据）。假设 `user_id = 10086 AND shop_id > 200` 命中 **5,000 条**索引项，但满足 `status = 1` 的只有 **50 条**：

```text
# 关闭 ICP（MySQL 5.5 时代）—— 先全量回表再过滤，白跑 4,950 趟！
InnoDB 扫索引得 5,000 条 ──▶ 全部回表 5,000 次取整行 ──▶ Server 层查 status=1 ──▶ 扔掉 4,950 条，剩 50 条

# 开启 ICP（MySQL 8.0 默认）—— 在索引叶子上先验货，只让合格的去回表！
InnoDB 扫索引得 5,000 条 ──▶ 顺手看叶子自带的 status=1（淘汰 4,950 条）──▶ 仅回表 50 次 ──▶ 返回 50 条
```

妙就妙在：`status` 虽然没参与 B+ 树定位，但**它的值就明晃晃地印在二级索引叶子节点上**！大管家提前把 `status = 1` 下推给仓库管理员，管理员翻索引卡片时顺手一核对，原地划掉 4,950 张废卡，**回表次数从 5,000 次暴降到 50 次，直接砍掉 99% 的随机 I/O**！

用好 ICP 务必记住 **3 个认知边界**（依据 MySQL 8.0 官方手册）：

1. **`Using index condition` ≠ `Using index`**：`Using index` 是覆盖索引（**0 回表**）；`Using index condition` 只是索引下推（**减少回表，但合格的 50 行仍要回表**）。
2. **ICP 治标，调索引顺序才治本**：ICP 省了 4,950 次回表，但 5,000 条索引项依然全扫了一遍；改成 `(user_id, status, shop_id)` 后，连索引扫描都直接缩成 50 条！
3. **官方适用限制**：InnoDB 中 ICP **仅用于需要回表的二级索引**（聚簇索引叶子本就是整行，不走 ICP），适用 `range`、`ref`、`eq_ref`、`ref_or_null`；条件含子查询、存储函数或虚拟生成列索引时无法下推。

---

## 三、SQL 实战闭环：3 套方案与 `EXPLAIN` 实测对照

沿用订单表（3 个索引列均为 `NOT NULL`，键宽 `8 + 4 + 1 = 13` 字节），在 MySQL 8.0 中用 3 套查询验证完整优化闭环：

```sql
-- 1. 建表：保留旧索引 idx_u_s_st (user_id, shop_id, status)，总键宽 13 字节
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID，聚簇索引键',
    order_no VARCHAR(32) NOT NULL COMMENT '订单号',
    user_id BIGINT UNSIGNED NOT NULL COMMENT '用户ID（8字节）',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID（4字节）',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付（1字节）',
    amount DECIMAL(10, 2) NOT NULL COMMENT '金额（非索引列，触发回表）',
    PRIMARY KEY (id),
    KEY idx_u_s_st (user_id, shop_id, status)  -- 范围列 shop_id 夹在中间
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电商订单表（1000万行）';

-- 2. 方案一（反例）：用 NO_ICP 提示关闭索引下推，模拟无 ICP 场景
--    截断在 shop_id（key_len=12），5,000 行全部回表后再过滤 status=1
EXPLAIN SELECT /*+ NO_ICP(t_order idx_u_s_st) */ *
FROM t_order WHERE user_id = 10086 AND shop_id > 200 AND status = 1;

-- 3. 方案二（兜底）：默认开启 ICP，仍截断在 shop_id（key_len=12）
--    Extra 现 Using index condition，status=1 下推至 InnoDB 过滤，回表减至 50 次
EXPLAIN SELECT *
FROM t_order WHERE user_id = 10086 AND shop_id > 200 AND status = 1;

-- 4. 方案三（治本）：补建“等值列在前、范围列在后”的联合索引
ALTER TABLE t_order ADD INDEX idx_u_st_s (user_id, status, shop_id);

-- 5. 再次验证：3 列吃满（key_len=13），扫描行数与回表数同降至 50
EXPLAIN SELECT *
FROM t_order WHERE user_id = 10086 AND shop_id > 200 AND status = 1;
```

3 套方案的 `EXPLAIN` 核心指标对照如下（假设 `shop_id > 200` 命中 5,000 行，其中 `status = 1` 占 50 行）：

```text
-- MySQL 8.0 EXPLAIN 对照（键宽：user_id=8, shop_id=4, status=1）
方案             | type  | key        | key_len | rows | Extra                 | 索引扫描 / 回表
-----------------|-------|------------|---------|------|-----------------------|------------------
1. 关闭ICP(旧索引)| range | idx_u_s_st | 12      | 5000 | Using where           | 扫5000 / 回表5000
2. 默认ICP(旧索引)| range | idx_u_s_st | 12      | 5000 | Using index condition | 扫5000 / 回表50
3. 调整索引顺序  | range | idx_u_st_s | 13      | 50   | Using index condition | 扫50   / 回表50
```

这里顺带解开一个实操高频困惑：**方案 3 明明 3 列吃满了，为何 `Extra` 还是 `Using index condition`？** 因为 MySQL 8.0 对二级索引 `range` 扫描默认会把范围边界条件也顺手下推校验。**检验范围截断到底治没治好，别只看字样，真正硬核的尺子是 `key_len` 从 12 涨到 13，且 `rows` 从 5,000 骤降到 50！**

---

## 四、信创对照：达梦 DM8 的异同与避坑

在信创国产化切换到 **达梦数据库 DM8** 后，复合索引底层同样是 B+ 树，遇上范围条件同样会在右侧列截断（`#SSEK2` 的 `scan_range` 只能收窄到 `shop_id > 200`，治本办法依然是把等值列放前面、范围列放后面），但在“索引下推”的控制开关与计划判读上有两个极易踩坑的差异：

1. **达梦版 ICP 由参数 `ENABLE_INDEX_FILTER` 控制，看 `#SLCT2` 与 `#BLKUP2` 上下位验真**：达梦不会打印 `Using index condition`，而是通过会话级动态参数 **`ENABLE_INDEX_FILTER`** 控制索引层过滤（`0` 关闭、`1` 在 `SSEK2` 后回表前先过滤、`2` 在 `1` 基础上进一步优化 `IN` 列表）。树状执行计划自下而上阅读时，盯紧 `#SLCT2`（条件过滤）和 `#BLKUP2`（回表取列）的上下层级即可一秒验真：
   - 未启用（`0`）：`#SSEK2` → `#BLKUP2` → `#SLCT2`（先全量回表取整行，再到顶上过滤，随机 I/O 极高）；
   - 已启用（`1`）：`#SSEK2` → `#SLCT2` → `#BLKUP2`（**`#SLCT2` 下沉到 `#BLKUP2` 下方**，先在索引层筛掉无关行，仅对少量命中行回表）。
2. **避坑：别默认达梦一定开启索引过滤**：不同发行版本的 DM8 对 `ENABLE_INDEX_FILTER` 的出厂默认值存在差异（不少早期生产基线默认为 `0` 关闭，较新版本手册才见默认调整为 `1`）。从 MySQL 迁入达梦后若发现范围复合查询变慢，务必先查 `V$DM_INI` 核实开关值，并在 `EXPLAIN` 里确认 `#SLCT2` 是否落在 `#BLKUP2` 下方；优先调整索引列顺序治本，必要时可用 HINT `/*+ ENABLE_INDEX_FILTER(1) */` 实测对比。

```sql
-- 1. 达梦 DM8：核查当前实例的索引过滤参数值（0=关闭，1=回表前过滤，2=含IN优化）
SELECT PARA_NAME, PARA_VALUE
FROM V$DM_INI
WHERE PARA_NAME = 'ENABLE_INDEX_FILTER';

-- 2. 对比关闭与开启索引过滤的计划层级（盯紧 #SLCT2 在 #BLKUP2 上方还是下方）
EXPLAIN SELECT /*+ ENABLE_INDEX_FILTER(0) */ *
FROM t_order WHERE user_id = 10086 AND shop_id > 200 AND status = 1;

EXPLAIN SELECT /*+ ENABLE_INDEX_FILTER(1) */ *
FROM t_order WHERE user_id = 10086 AND shop_id > 200 AND status = 1;
```

---

## 五、今日速记口诀与下篇预告

把今天范围截断与索引下推的核心心法压成 4 句口诀，写 SQL 和评审索引随时套用：

1. **范围一出现，右列就断电**：联合索引 `(a, b, c)` 遇 `b > 5`、`BETWEEN` 等范围条件，右侧 `c` 失去全局有序性，无法收窄定位区间。
2. **等值放前面，范围摆最后**：把 `(a, b, c)` 调成 `(a, c, b)` 才能彻底治本，让 `key_len` 吃满、扫描行数骤降。
3. **ICP 减回表，但不是 0 回表**：`Using index condition` 在索引层提前筛人，省回表不省索引扫描，切勿与覆盖索引 `Using index` 混淆。
4. **达梦查 `ENABLE_INDEX_FILTER`，盯紧 `SLCT2` 上下位**：不同版本 DM8 默认值不一，计划里 `#SLCT2` 落在 `#BLKUP2` 下方才算提前过滤生效。

> 👉 **下篇预告**：前 4 篇我们已经反复用 `EXPLAIN` 的 `type`、`key`、`key_len`、`rows`、`Extra` 验明索引真伪，但很多同学面对一整排字段还是心里发虚：`ref`、`range`、`index`、`ALL` 到底差多远？`rows` 是精确值还是估算值？下一篇 **《SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门》**，帮你彻底打通 SQL 诊断的“X 光机”！
