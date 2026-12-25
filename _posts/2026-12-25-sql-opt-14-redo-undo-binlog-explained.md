---
layout: post
title: "SQL 与数据库优化（十四）：断电数据为什么不丢？大白话讲清 Redo Log、Undo Log 与 Binlog 三大日志"
date: 2026-12-25 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-14-redo-undo-binlog-explained
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 14
tags: ["SQL", "MySQL", "InnoDB", "Redo Log", "Undo Log", "Binlog", "达梦DM8"]
description: "机房突然断电，刚提交的扣款数据为何不丢？本文基于 MySQL 8.0/8.4 LTS，从 WAL 切入，用一条 UPDATE 串起 Redo、Undo、Binlog 与两阶段提交，附达梦 DM8 对照。"
---

凌晨两点，机房机柜突然掉电。业务群瞬间炸锅：“刚才用户充值的 100 元刚提示成功，数据库重启后钱不会没了吧？”服务拉起一查——已提交的订单一条不差，执行到一半的事务也干干净净退回了原样。

很多同学都背过“MySQL 有 Redo、Undo、Binlog 三大日志”，但一被问“改数据直接写磁盘不行吗，为啥要折腾三份日志？”就卡壳。

用**“百货店掌柜记账”**一秒看懂：每卖一笔货都跑进大仓库找对应货架改库存（**随机写磁盘**），客人早排到马路对面了。聪明的掌柜会**先在手边账本上飞快记一笔流水**（**顺序写日志**），等打烊再统一去仓库盘点落账！半夜停电也不怕，天亮照着流水账本就能把账原样补齐。这就是数据库核心的 **WAL（Write-Ahead Logging，预写日志，大白话就是“先顺序记日志，再异步刷磁盘”）** 思想。

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，用一条 `UPDATE` 扣款串通 **Buffer Pool、Undo Log、Redo Log、Binlog 与两阶段提交** 的因果闭环，并附信创达梦 DM8 对照避坑。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 12 篇**：[SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则](https://www.coderli.com/sql-opt-12-index-design-five-golden-rules/)
> - **第 13 篇**：[SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？](https://www.coderli.com/sql-opt-13-batch-write-and-large-delete/)
> - **第 14 篇（本文）**：SQL 与数据库优化（十四）：断电数据为什么不丢？大白话讲清 Redo Log、Undo Log 与 Binlog 三大日志
> - **第 15 篇（预告）**：SQL 与数据库优化（十五）：脏读、不可重复读、幻读分不清？用转账与查账小例子一次讲透 4 大事务隔离级别
> - **第 16 篇（预告）**：SQL 与数据库优化（十六）：MVCC 多版本并发控制原理——为什么查询不加锁也能读到一致的旧版本数据？

<!--more-->

## 一、先分清角色：三大日志各管什么？

MySQL 分 **Server 层**与 **InnoDB 存储引擎层**，而“防反悔”、“防断电”、“做主从归档”各不相同，于是有了三份日志：

1. **Undo Log（回滚日志，InnoDB 层）——“反悔药 + 时光机”**
   改数据前先记一条**逻辑反向操作**（余额 `500 -> 400`，Undo 记“改回 `500`”）。它干两件大事：一是出错或 `ROLLBACK` 时原样撤销，保**原子性**；二是支撑 **MVCC（多版本并发控制，大白话就是“让并发查询顺着旧版本链读快照，读写互不阻塞”）**。MySQL 8.0 / 8.4 LTS 初始化默认创建两个独立表空间 **`undo_001`、`undo_002`**（早期 5.7 曾混在系统表空间 `ibdata1` 难以回收），并默认 `innodb_undo_log_truncate = ON` 自动截断释放。
2. **Redo Log（重做日志，InnoDB 层）——“防断电草稿本”**
   记录**物理页级修改**（如“表空间 X 第 Y 页偏移 Z 处改为 `400`”），保**持久性**与**崩溃恢复（Crash-Safe）**。数据先在内存 **Buffer Pool（缓冲池，大白话即内存高速工作台）** 中改动，尚未刷回 `.ibd` 的数据页叫**脏页**；断电后内存清空，重启就靠磁盘上落盘的 Redo Log 把已提交脏页重做回来。
   > 💡 **8.0.30+ / 8.4 LTS 必知变化**：早期 5.7/8.0 的 `ib_logfile0/1`、`innodb_log_file_size` 与 `innodb_log_files_in_group` 均已废弃。**MySQL 8.0.30+ / 8.4 LTS** 统一由动态参数 **`innodb_redo_log_capacity`**（默认 **100 MiB**，可在线扩容免重启）管理，底层在 `#innodb_redo/` 下循环维护 **32 个** `#ib_redoN` 文件。
3. **Binlog（归档日志，Server 层）——“总账本与同步快递单”**
   Redo Log 空间固定会循环覆盖，不能存历史全账。Server 层于是用引擎通用的**逻辑日志 Binlog** 持续追加写，专管**主从复制**、**误删按时间点恢复（PITR）**与 CDC 同步。MySQL 8.0 / 8.4 LTS 默认开启（`log_bin = ON`），默认 **`binlog_format = ROW`**（记录行变更前后值，8.4 已标明未来将只保留 `ROW`），默认通过 **`binlog_expire_logs_seconds`** 保留 **30 天**（`2592000` 秒；旧版 `expire_logs_days` 在 **8.4 LTS 已正式移除**）。

---

## 二、一条 UPDATE 的奇幻漂流：两阶段提交如何防主从分裂？

把三大日志放进一条真实扣款 SQL 走一遍（设 `id = 1001` 原余额 `500`，执行 `UPDATE t_account SET balance = balance - 100 WHERE id = 1001;`）：

1. **读页进内存**：InnoDB 在 Buffer Pool 中定位 `id = 1001` 所在数据页（不在则从磁盘读入）。
2. **写 Undo Log**：记录旧值 `balance = 500`，供回滚与并发快照读（Undo 页自身的改动也会记入 Redo）。
3. **改内存脏页**：把 Buffer Pool 中该行余额改成 `400`（此时磁盘 `.ibd` 仍是 `500`）。
4. **写 Redo Log（Prepare 态）**：把物理页改动写入 Redo Log 并刷盘，状态标记为 **`PREPARE`**——这是**两阶段提交（2PC）第一阶段**。
5. **写 Binlog**：Server 层生成这条修改的 `ROW` 格式事件并写入 Binlog 刷盘。
6. **Redo Log 标为 Commit**：引擎层在 Redo Log 中写入 **`COMMIT` 标记**——这是**两阶段提交第二阶段**，客户端立刻收到更新成功！内存脏页稍后由后台线程异步刷回磁盘。

**为什么非要把 Redo 拆成 `PREPARE` 和 `COMMIT` 两步？** 反证法一推即破：
- **先写死 Redo 再写 Binlog**：写完 Redo 断电，主库恢复出 `400`，但 Binlog 没落盘，从库与备份恢复却是 `500`——**主库扣了钱、从库没扣！**
- **先写死 Binlog 再写 Redo**：写完 Binlog 断电，主库回退为 `500`，从库重放 Binlog 却变成 `400`——**依旧主从分裂！**

有了**两阶段提交**，无论在哪一微秒拔电源，重启恢复的规则都清晰闭合：
- **在写完 Undo / 改脏页后断电（步骤 4 前）**：Redo 尚未落盘，重启直接丢弃内存脏页，按 Undo 保持原值 `500`；
- **在 Redo `PREPARE` 后、Binlog 写完前断电（步骤 4–5 间）**：重启发现 Redo 为 `PREPARE` 但 Binlog 不完整，自动按 Undo 回滚回 `500`（主从同为 `500`）；
- **在 Binlog 落盘后、Redo `COMMIT` 前断电（步骤 5–6 间）**：重启发现 Redo 为 `PREPARE` 且 Binlog 已完整落盘，InnoDB 自动补成 `COMMIT` 保留 `400`（主从同为 `400`）。

你看，靠这一张“预备 + 确认”的交叉校验网，彻底消灭了断电后主从两头对不上账的死角！

---

## 三、“双 1”刷盘取舍与 MySQL 8.4 巡检闭环

光有两阶段提交还不够——如果日志本身还躺在内存里没真正落盘，一断电照样白搭。真正决定“断电零丢数据”的是**两个刷盘开关**（金融、订单等核心库强制推荐**“双 1 配置”**）：

- **`innodb_flush_log_at_trx_commit`（Redo 刷盘，默认 `1`）**：`1` 每次提交立刻 `fsync` 落盘（断电零丢失）；`2` 提交先写进操作系统 Page Cache、后台约每秒刷盘（MySQL 崩溃不丢，整机断电最多丢约 1 秒）；`0` 留在内存 Log Buffer 每秒写盘（MySQL 崩溃也会丢约 1 秒）。
- **`sync_binlog`（Binlog 刷盘，默认 `1`）**：`1` 每次提交同步落盘；`0` 交由操作系统决定时机；`N`（如 `100`）每累计 N 组提交刷盘一次（性能稍高，但断电可能丢最近未刷盘的 Binlog）。

下面用建表、`UPDATE` 定位验证与 **MySQL 8.0.30+ / 8.4 LTS 巡检命令** 完成闭环（注意用主键定位 `UPDATE`，让 `EXPLAIN` 命中 `PRIMARY` 仅扫 1 行，把三份日志的写入体积压到最低）：

```sql
-- 1. 建表：自增主键让 UPDATE 精准命中单行，避免全表扫描放大 Undo/Redo/Binlog 体积
CREATE TABLE t_account (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '账户主键ID',
    user_name VARCHAR(32) NOT NULL COMMENT '用户姓名',
    balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00 COMMENT '账户余额（元）',
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户资金账户表';

-- 2. 先用 EXPLAIN 确认 UPDATE 精准走主键（type=range, key=PRIMARY, rows=1），再执行扣款事务
EXPLAIN UPDATE t_account SET balance = balance - 100.00 WHERE id = 1001;
BEGIN;
UPDATE t_account SET balance = balance - 100.00 WHERE id = 1001; -- 依次触发 Undo -> 改脏页 -> Redo PREPARE
COMMIT; -- “双 1”下确认 Binlog 与 Redo COMMIT 均 fsync 落盘后才返回成功

-- 3. 生产一键巡检：核查三大日志核心参数（MySQL 8.4 LTS 规范参数名）
SHOW VARIABLES WHERE Variable_name IN (
    'innodb_redo_log_capacity',       -- Redo总容量（默认100MiB，生产常调2G~8G）
    'innodb_flush_log_at_trx_commit', -- Redo刷盘策略（核心库必须=1）
    'innodb_undo_log_truncate',       -- Undo自动截断（默认ON）
    'log_bin', 'binlog_format',       -- 默认 ON 与 ROW
    'binlog_expire_logs_seconds',     -- 保留秒数（默认30天，8.4已移除expire_logs_days）
    'sync_binlog'                     -- Binlog刷盘策略（核心库必须=1）
);

-- 4. 核查 Undo 表空间与 Binlog 写入位点（MySQL 8.4 已移除 SHOW MASTER STATUS）
SHOW STATUS LIKE 'Innodb_undo_tablespaces%'; -- 默认可见 2 个活跃表空间（undo_001/undo_002）
SHOW BINARY LOG STATUS;                      -- 8.4 标准命令，查看当前写入的 Binlog 文件与位点
```

一张表记住三大日志核心分工与防丢底线：

```text
-- MySQL 8.0 / 8.4 LTS 三大日志全景对照
日志类型  | 所属层级  | 记录内容      | 写入方式        | 核心使命                  | 防丢关键配置
----------|-----------|---------------|-----------------|---------------------------|----------------------------------
Redo Log  | InnoDB层  | 物理页修改    | 32文件循环写    | 断电崩溃恢复（持久性）    | innodb_flush_log_at_trx_commit=1
Undo Log  | InnoDB层  | 逻辑反向操作  | 独立Undo表空间  | 事务回滚（原子性）+ MVCC  | innodb_undo_log_truncate=ON
Binlog    | Server层  | ROW行级变更   | 持续追加切文件  | 主从复制 + 时间点恢复     | sync_binlog=1 + ROW 格式
```

---

## 四、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，千万别照搬 MySQL 去数据目录里找“Binlog 文件”——达梦采用单引擎一体化架构，日志机制有 **3 个最易踩中的实战差异**：

1. **无独立 Binlog，也不需要 MySQL 的跨层两阶段提交**：达梦用统一的**联机重做日志（REDO）**统筹崩溃恢复，实例默认至少创建 2 个循环使用的日志文件（`DAMENG01.log`、`DAMENG02.log`，默认各 256 MB）。主备**数据守护**集群也是直接把主库物理 REDO 发给备库重做。运维切记：**达梦联机 REDO 只能扩容或新增文件，不能缩小或删除**，高并发写库前务必提前规划容量。
2. **归档日志 + `RLOG_APPEND_LOGIC` 才对应 Binlog 能力**：开启本地归档（`ARCH_INI = 1`）后，REDO 会同步写归档用于时间点恢复。**最大避坑点**：达梦默认 **`RLOG_APPEND_LOGIC = 0`**，此时归档只记物理页变更，用 `DBMS_LOGMNR`、Flink CDC 或 DMHS 同步数据时完全挖不出 SQL 记录！必须将其改为 **`1`**（有主键表记主键列）或 **`2`**（不论有无主键均记全列，异构同步最稳妥）。
3. **Undo 集中在 `ROLL` 表空间，紧盯 `UNDO_RETENTION`**：回滚记录统一写入 **`ROLL.DBF`**，默认 **`UNDO_RETENTION = 90`**（秒）决定已提交回滚页保留时长。大报表查询或闪回查询一旦超过 90 秒，极易报“**回滚记录版本太旧，无法获取用户记录**”，需适度调大该参数并设置 `UNDO_SPACE` 上限防表空间爆满。

```sql
-- 1. 达梦 DM8：查看联机 REDO 大小、当前 LSN 与归档/回滚核心参数
SELECT FILE_ID, PATH, RLOG_SIZE / 1024 / 1024 AS SIZE_MB FROM V$RLOGFILE;
SELECT CUR_LSN, FILE_LSN, FLUSH_LSN FROM V$RLOG;
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI
WHERE PARA_NAME IN ('ARCH_INI', 'RLOG_APPEND_LOGIC', 'UNDO_RETENTION', 'UNDO_SPACE');

-- 2. 开启逻辑附加日志供 CDC/日志挖掘（1=动态生效并写入 dm.ini，2=记录全列变更）
-- SP_SET_PARA_VALUE(1, 'RLOG_APPEND_LOGIC', 2);
```

---

## 五、今日速记口诀与下篇预告

4 句速记口诀打包带走：

1. **WAL 思想提速度**：先顺序写日志、后异步刷脏页，把随机写磁盘变成极速顺序写。
2. **三大日志各司其职**：Undo 管回滚与快照读、Redo 管断电恢复、Binlog 管主从与归档。
3. **两阶段配“双 1”最稳**：`PREPARE -> Binlog -> COMMIT` 锁死主从一致；核心库牢记 `innodb_flush_log_at_trx_commit = 1` 与 `sync_binlog = 1`。
4. **达梦无 Binlog 避三坑**：REDO 只能扩不能缩；对接 CDC 必开归档且设 `RLOG_APPEND_LOGIC = 1/2`；大查询提防 `UNDO_RETENTION` 过期报错。

> 👉 **下篇预告**：今天知道 Undo Log 能保留“历史旧版本”，那么两个事务并发转账、查账时，到底该读旧值还是新值？什么是脏读、不可重复读与幻读？下一篇 **《SQL 与数据库优化（十五）：脏读、不可重复读、幻读分不清？用转账与查账小例子一次讲透 4 大事务隔离级别》**，用 2 个生活小例子一次讲透！
