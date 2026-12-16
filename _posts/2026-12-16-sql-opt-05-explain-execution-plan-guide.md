---
layout: post
title: "SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门"
date: 2026-12-16 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-05-explain-execution-plan-guide
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 5
tags: ["SQL", "MySQL", "数据库优化", "EXPLAIN", "慢查询", "达梦DM8"]
description: "面对 EXPLAIN 一大排陌生字段无从下手？本文拆解日常调优 90% 用得上的 type、key、rows、Extra 四个核心列，配真实慢 SQL 优化前后对照，并附达梦 DM8 树状执行计划读法与避坑。"
---

前 4 篇我们已经多次请出 **`EXPLAIN`** 来验明索引真伪。可真到线上救火，小王还是心里打鼓：今天运营后台“查店铺已支付订单并按金额倒序”接口卡死 4 秒，他在慢 SQL 前加上 `EXPLAIN` 一回车，屏幕蹦出一整排 **12 个英文列**——`id`、`select_type`、`partitions`、`possible_keys`、`key_len`、`ref`、`filtered`、`Extra`……密密麻麻像张医院化验单，根本不知道先看哪一格！

其实完全不用死背 12 个字段。把 `EXPLAIN` 想象成发车前的 **“导航路线预演”**：**执行计划（Execution Plan，大白话就是数据库优化器在真正取数前，先为你画好的一张查询施工图）**。日常 90% 的慢 SQL 诊断，**盯死 `type`、`key`、`rows`、`Extra` 这 4 个核心列**就能一眼抓出病根。今天花 6 分钟，手把手打通 SQL 诊断的“X 光机”。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 3 篇**：[SQL 与数据库优化（三）：联合索引与最左前缀法则——为什么 (a, b, c) 跳着查就会让索引失效？](https://www.coderli.com/sql-opt-03-composite-index-leftmost-prefix/)
> - **第 4 篇**：[SQL 与数据库优化（四）：索引下推（ICP）与范围查询截断——为什么 WHERE a = 1 AND b > 5 AND c = 2 用不到 c？](https://www.coderli.com/sql-opt-04-index-condition-pushdown-range/)
> - **第 5 篇（本文）**：SQL 与数据库优化（五）：手把手看懂 EXPLAIN 执行计划——type、key、rows、Extra 四个核心列入门
> - **第 6 篇（预告）**：SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）
> - **第 7 篇（预告）**：SQL 与数据库优化（七）：ORDER BY 为什么出现 Using filesort？利用联合索引彻底消除文件排序

<!--more-->

## 一、第一眼看 `type`：数据库找数据的 6 档速度阶梯

**`type`（访问类型，大白话就是数据库准备用什么“姿势”去表里找数据）**，是整张执行计划最直白的快慢晴雨表。官方细分了十几种，日常开发**按从快到慢记牢这 6 个主力档位**即可：

| 档位（快→慢） | 大白话含义 | 典型 SQL 场景 | 性能评级 |
| --- | --- | --- | --- |
| **`const`** | 凭唯一门牌直达，最多命中 **1 行** | 主键或唯一索引等值查（`WHERE id = 888`） | 🟢 极速天花板 |
| **`eq_ref`** | 联表时驱动表每来一行，被驱动表按主键/唯一非空索引精准匹配 **1 行** | `JOIN` 关联对方主键（`ON a.user_id = u.id`） | 🟢 联表最优解 |
| **`ref`** | 用普通非唯一索引等值查找，可能命中一批行 | 普通二级索引等值查（`WHERE shop_id = 201`） | 🟢 线上优等生 |
| **`range`** | 只扫描索引里的**连续一段区间** | `>`、`<`、`BETWEEN`、`IN`、左前缀 `LIKE 'abc%'` | 🟡 合格线 |
| **`index`** | **全索引扫描**：把整棵索引树从头扫到尾 | 无有效 `WHERE`，但查询列全在索引内 | 🟠 警惕全扫 |
| **`ALL`** | **全表扫描**：把聚簇索引从第 1 页翻到末页 | 没建索引或索引失效 | 🔴 高危红灯 |

> 💡 **新手头号误区：`type = index` 不是“高效走索引”！**
> `index` 和 `ALL` 本质都是**从头扫到尾**，区别仅在于 `index` 扫的是更“瘦”的二级索引树，省了些磁盘 I/O。千万级大表出现 `type = index`，照样能拖垮接口！

记住一条硬标准：**线上核心 SQL 至少压到 `range`，力争做到 `ref` 或 `const`；见 `ALL` 必查，见 `index` 别大意。**

---

## 二、第二眼看 `key` 与 `rows`：选了谁？要翻多少行？

看清查找姿势后，紧接着核实两个问题：**到底用没用上索引？大概得翻多少行？**

### 1. `possible_keys` vs `key`：候选名单与最终上场选手

- **`possible_keys`**：优化器初步相中的“候选索引名单”。
- **`key`**：优化器算完代价后**最终拍板上场**的索引（没用索引就是 `NULL`）。若用了联合索引，顺手看一眼紧挨着的 **`key_len`**（前两篇讲过的字节尺子），就能确认联合索引吃进了前几列。

排查慢 SQL 时，重点盯住两种看似反常的组合：

1. **`possible_keys` 有值，但 `key` 为 `NULL`（有索引却不用）**：说明优化器嫌索引太贵主动放弃了！常见原因：条件过滤性太差（命中比例过高，随机回表比全表顺序扫还慢）、表统计信息过期，或 SQL 踩了函数包裹、隐式转换等失效坑（第 6 篇专拆）。
2. **`possible_keys` 为 `NULL`，但 `key` 有值（没候选却走了索引）**：并非 Bug，通常是无 `WHERE` 条件却触发了**覆盖全索引扫描**（`type = index` + `Extra = Using index`）——扫瘦索引树比扫整张宽表省 I/O。

### 2. `rows`：优化器的“估算值”，存疑怎么查真账？

**`rows`（预估扫描行数，大白话就是优化器根据统计信息，猜自己为凑齐结果大约要检查多少行）**，越小越好。

务必牢记：**普通 `EXPLAIN` 不会真正执行 SQL**，`rows` 只是采样估算出来的账面数字。若表刚大批量增删、统计信息失真，`rows` 可能与真实情况天差地别。从 **MySQL 8.0.18** 起，可以用 **`EXPLAIN ANALYZE`** 验真——它会**真正执行这条 SQL**，以树状格式并排打印预估行数与真实耗时、真实扫描行数（`actual time`、`actual rows`）。（⚠️ 提示：因会真跑 SQL，线上大表慢查请尽量在从库或测试库谨慎使用。）

---

## 三、第三眼看 `Extra`：读懂这 5 个“红绿灯”信号

`Extra`（附加信息）藏着数据库在找行之外**偷偷多干的苦活**，盯紧这 5 个高频信号灯即可：

- 🟢 **`Using index`（绿灯·最香）**：命中**覆盖索引**（第 2 篇详讲），所查列全在二级索引树里，**0 回表**。
- 🟡 **`Using index condition`（黄绿灯·省回表）**：触发**索引下推 ICP**（第 4 篇详讲），在引擎层提前筛掉废记录，**减少回表，但合格行仍需回表**。
- 🟡 **`Using where`（常规提示·看搭档）**：数据交给 Server 层后又做了 `WHERE` 二次过滤。本身不可怕，但**若搭档 `type = ALL` 或 `rows` 动辄几十万**，说明索引没拦住无关数据。
- 🔴 **`Using filesort`（红灯·额外排序）**：`ORDER BY` 借不到索引顺序，被迫额外排一遍。名字带 `file` 不代表一定写盘——小结果在内存 `sort_buffer` 排，装不下才落磁盘临时文件；大数据集极耗 CPU 与 I/O（第 7 篇专治）。
- 🔴 **`Using temporary`（高危红灯·建临时表）**：执行 `GROUP BY`、`DISTINCT` 或 `UNION` 时被迫建内部临时表暂存中间结果，超限会转落磁盘，**高并发下极易打满 CPU 与 I/O**，见到务必优先优化！

---

## 四、SQL 实战闭环：从“满屏红灯”到“一路绿灯”

回到开头卡死 4 秒的慢 SQL，我们在千万行订单表 `t_order` 上用 5 条查询走完诊断闭环：

```sql
-- 1. 建表：初期只有主键，漏建了店铺+状态业务索引
CREATE TABLE t_order (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '主键ID，聚簇索引',
    order_no VARCHAR(32) NOT NULL COMMENT '订单号',
    shop_id INT UNSIGNED NOT NULL COMMENT '店铺ID',
    status TINYINT NOT NULL DEFAULT 0 COMMENT '状态：0待支付 1已支付',
    amount DECIMAL(10, 2) NOT NULL COMMENT '订单金额',
    remark VARCHAR(128) NOT NULL DEFAULT '' COMMENT '备注（非索引宽列）',
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='电商订单表（1000万行）';

-- SQL1（原慢查询）：缺索引且按金额倒序，触发 ALL + Using filesort 双红灯
EXPLAIN SELECT order_no, amount
FROM t_order WHERE shop_id = 201 AND status = 1 ORDER BY amount DESC;

-- SQL2（主键直达）：type = const，最多查 1 行
EXPLAIN SELECT order_no, amount FROM t_order WHERE id = 88888;

-- SQL3（半成品）：补建 (shop_id, status)，定位变快但仍需回表+额外排序
ALTER TABLE t_order ADD INDEX idx_shop_st (shop_id, status);
EXPLAIN SELECT order_no, amount
FROM t_order WHERE shop_id = 201 AND status = 1 ORDER BY amount DESC;

-- SQL4（终极优化）：按筛选+排序+覆盖重建联合索引，并删掉冗余旧索引
ALTER TABLE t_order
    DROP INDEX idx_shop_st,
    ADD INDEX idx_shop_st_amt_no (shop_id, status, amount, order_no);
EXPLAIN SELECT order_no, amount
FROM t_order WHERE shop_id = 201 AND status = 1 ORDER BY amount DESC;

-- SQL5（假走索引警惕）：无 WHERE 仅查索引列，出现 possible_keys=NULL 但 key 有值
EXPLAIN SELECT order_no FROM t_order;
```

5 条 SQL 的核心 4 列实测对照如下：

```text
-- MySQL 8.0 EXPLAIN 四大核心列对照
SQL             | type  | possible_keys      | key                | rows     | Extra
----------------|-------|--------------------|--------------------|----------|---------------------------------
SQL1 原慢查询   | ALL   | NULL               | NULL               | 10000000 | Using where; Using filesort (双红)
SQL2 主键直达   | const | PRIMARY            | PRIMARY            | 1        | NULL (极速)
SQL3 仅筛选索引 | ref   | idx_shop_st        | idx_shop_st        | 5000     | Using filesort (需回表+额外排序)
SQL4 覆盖有序   | ref   | idx_shop_st_amt_no | idx_shop_st_amt_no | 5000     | Backward index scan; Using index
SQL5 无条件全扫 | index | NULL               | idx_shop_st_amt_no | 10000000 | Using index (全索引扫描, 莫大意)
```

细看 **SQL3 → SQL4** 的质变：建了 `idx_shop_st` 后虽把 `ALL` 压成 `ref`、`rows` 降到 5,000，但既要回表 5,000 次取金额与订单号，还得额外 `Using filesort`；换成 **`(shop_id, status, amount, order_no)`** 后，MySQL 8.0 直接触发 **`Backward index scan; Using index`**（沿索引天然顺序逆向直读），**0 回表、0 额外排序**，接口从 4 秒直降几毫秒！

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8** 后，同样在 SQL 前加 **`EXPLAIN`**，但展示形态与 MySQL 截然不同——MySQL 是“横排表格”，达梦打印的是一棵**缩进树状执行计划**，入门抓牢 3 个对应点与 1 个避坑点即可：

1. **读树口诀“最右最上先执行”**：达梦按缩进表达数据流，**缩进越深越靠右越先执行，同缩进先上后下**，数据自下而上汇总到顶层 `#NSET2`（输出最终结果集）。每个节点后的三元组 **`[代价, 估算行数, 单行字节数]`** 中，第 2 项就是 MySQL 的 `rows`。
2. **核心操作符一秒映射 MySQL**：**`#CSCN2`**（聚集索引全扫）对应 `ALL`；**`#SSCN`**（二级索引全扫）对应 `index`（同样别误以为高效定位）；**`#SSEK2` / `#CSEK2`**（索引定位，带 `scan_range` 区间）对应 `const / ref / range`；**`#BLKUP2`** 代表回表（消掉它即达成覆盖索引）；**`#SORT3`** 对应 `Using filesort`。
3. **避坑：普通 `EXPLAIN` 同样不执行 SQL，核真耗时要会话级开监控**：怀疑估算失真时，在 DIsql 中先会话级开启 `MONITOR_SQL_EXEC`（官方默认 `ENABLE_MONITOR=1`、`MONITOR_TIME=1`，而 `MONITOR_SQL_EXEC=0`），再用 `SET AUTOTRACE TRACEONLY`（三元组会显示 `估算->实际` 行数对比）或执行后调用 `CALL ET(<执行号>);` 查各节点微秒耗时占比。**排查完务必改回 `0` 关闭，切忌生产全局常开拖累吞吐！**

```sql
-- 1. 达梦 DM8：看树状计划（最右最上先执行；未建索引时常见 CSCN2 -> SLCT2 -> SORT3 -> PRJT2 -> NSET2）
EXPLAIN SELECT order_no, amount
FROM t_order WHERE shop_id = 201 AND status = 1 ORDER BY amount DESC;

-- 2. 会话级开启监控，用 AUTOTRACE 或 ET 核对估算 vs 实际行数与微秒耗时（仅影响当前会话）
SF_SET_SESSION_PARA_VALUE('MONITOR_SQL_EXEC', 1);
SET AUTOTRACE TRACEONLY;
SELECT order_no, amount FROM t_order WHERE shop_id = 201 AND status = 1 ORDER BY amount DESC;
-- 若已获取 SQL 执行号（如 916），可执行 CALL ET(916); 查看各操作符微秒耗时排名
SET AUTOTRACE OFF;
SF_SET_SESSION_PARA_VALUE('MONITOR_SQL_EXEC', 0);
```

---

## 六、今日速记口诀与下篇预告

把今天 `EXPLAIN` 入门精髓压成 4 句口诀，慢 SQL 告警 10 秒出结论：

1. **先看 `type` 定生死**：`const → eq_ref → ref → range` 才算合格，见 `ALL` 必改，见 `index` 别当真走索引。
2. **再核 `key` 与 `rows` 验真伪**：`possible_keys` 有值而 `key` 为空多半是索引被弃用；`rows` 是估算值，存疑请用 MySQL 8.0 `EXPLAIN ANALYZE` 实测。
3. **最后盯 `Extra` 排红灯**：`Using index` 最香，`Using filesort` 与 `Using temporary` 是两大性能杀手。
4. **达梦读树“最右最上”，查真账慎开 `ET`**：认准 `#CSCN2` 全表、`#SSEK2` 定位、`#BLKUP2` 回表、`#SORT3` 排序，核真耗时务必会话级开监控且用完即关。

> 👉 **下篇预告**：学会给 SQL 拍 X 光片后，下一篇直接上实战战场！为什么明明建了索引，加个 `DATE(create_time)`、写个 `LIKE '%手机'`、或字符串字段忘了加引号，索引就瞬间失效变 `ALL`？下一篇 **《SQL 与数据库优化（六）：线上最高频的 8 大索引失效写法陷阱（附实测改写对照）》**，把最容易踩的 8 个暗坑一网打尽！
