---
layout: post
title: "SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？"
date: 2026-12-24 14:00 +0800
author: onecoder
comments: true
slug: sql-opt-13-batch-write-and-large-delete
categories: ["数据库技术", "SQL与数据库优化实战系列"]
series: "SQL 与数据库优化实战系列"
series_order: 13
tags: ["SQL", "MySQL", "数据库优化", "批量写入", "大表治理", "达梦DM8"]
description: "清理半年前日志的一条 DELETE 为何让线上集体超时？本文基于 MySQL 8.0/8.4 拆解长锁阻塞、Undo 暴涨与主从延迟，给出主键分批、批量 INSERT、LOAD DATA 与达梦 DM8 对照。"
---

年底大扫除，开发同学想删掉半年前 500 万条过期日志腾空间，顺手在生产库敲下一条：`DELETE FROM t_order_log WHERE create_time < '2026-06-01';`。本以为“删老数据和下单互不干扰”，结果 30 秒不到，线上订单接口集体报错 `Lock wait timeout exceeded`，磁盘空间不降反升，只读从库延迟飙到十几分钟！

用**“早高峰在收费站开一辆 50 节车厢的超长货车”**一秒看懂原因：巨无霸堵死车道，后面小车全得干等（**长锁阻塞**）；车厢里还得为 500 万件货各抄一份“反悔底单”防半路折返（**Undo 暴涨**）；好不容易过闸，对面分站（**从库**）还得把整车货逐件重核一遍，后面的车流全被拖慢（**主从延迟**）。

今天花 6 分钟，基于 **MySQL 8.0 / 8.4 LTS**，拆透单条大 `DELETE`/`UPDATE` 的连锁雪崩，掌握**按主键分批小事务**与**批量写入 3 级提速法**，并附信创达梦 DM8 对照避坑。

> 📚 **《SQL 与数据库优化实战系列》连载目录**
> - **第 11 篇**：[SQL 与数据库优化（十一）：多表 JOIN 底层执行原理（NLJ / BNL / Hash Join）与反范式适度冗余取舍](https://www.coderli.com/sql-opt-11-join-algorithms-and-denormalization/)
> - **第 12 篇**：[SQL 与数据库优化（十二）：索引不是越多越好！区分度、前缀索引与建索引的 5 条黄金平衡原则](https://www.coderli.com/sql-opt-12-index-design-five-golden-rules/)
> - **第 13 篇（本文）**：SQL 与数据库优化（十三）：大表批量写入、UPDATE 与 DELETE 优化——为什么一条大删除能拖垮整个业务？
> - **第 14 篇（预告）**：SQL 与数据库优化（十四）：断电数据为什么不丢？大白话讲清 Redo Log、Undo Log 与 Binlog 三大日志
> - **第 15 篇（预告）**：SQL 与数据库优化（十五）：脏读、不可重复读、幻读分不清？用转账与查账小例子一次讲透 4 大事务隔离级别

<!--more-->

## 一、一条大 DELETE / UPDATE，如何引发 3 重雪崩？

InnoDB 中单条 SQL 默认自带一个独立事务。一口气删改几百万行等于引爆一颗**超级大事务炸弹**，同时击穿 **3 条链路**：

1. **长锁阻塞（卡死并发业务）**：默认可重复读（RR）下，`DELETE`/`UPDATE` 会锁住扫描到的记录，范围扫描还会加**间隙锁（Gap Lock，大白话就是“连相邻记录间的缝隙一并封住，禁止插入新行”）**；若 `WHERE` 没走索引退化为全表扫描，整张表几乎被锁死！并发写请求等待超过 `innodb_lock_wait_timeout`（MySQL 8.0/8.4 默认 **50 秒**），便抛出 **`ERROR 1205 (HY000): Lock wait timeout exceeded`**。
2. **Undo 日志暴涨与“KILL 回滚灾难”**：为了支持回滚与并发快照读（**MVCC 多版本并发控制**，大白话就是“改数据前把旧版本留底备查”），删改的每行都要写 **Undo Log（回滚日志）**。虽说 MySQL 8.0/8.4 默认开启 `innodb_undo_log_truncate = ON`（超 `innodb_max_undo_log_size` 默认 **1 GiB** 时自动截断），但**大事务一天不提交，Undo 页就被死死钉住无法清理**。此时慌忙 `KILL` 掉该 SQL 更危险：InnoDB 要把已删的几百万行逐条还原，耗时往往比删除更长！
3. **主从复制延迟飙升**：MySQL 8.0/8.4 默认 `binlog_format = ROW`（按行记录变更），从库虽默认启用多线程回放（`replica_parallel_workers = 4`、`replica_preserve_commit_order = ON`），但**单个大事务必须等主库提交后整包发送，且只能由 1 个回放线程串行重放 500 万行**，延迟瞬间飙升。

> 💡 **破除误区**：`DELETE` 后 `.ibd` 文件**不会立刻变小**！InnoDB 仅把记录标为“可复用空洞”供新数据填坑。清空整表请用 **`TRUNCATE TABLE`**；按月清流水表应提前建**时间分区表**，直接 `ALTER TABLE ... DROP PARTITION` 秒级归还空间。

---

## 二、大表 DELETE / UPDATE 标准动作：按主键分批小事务

解法朴素却极有效：**化整为零，拆成每批 500~1,000 行的小事务，每批提交后休眠 50~200 毫秒**，把锁、CPU 和复制带宽还给线上业务。

**新手常踩坑**：直接循环跑 `DELETE FROM t_order_log WHERE status = 2 AND create_time < '2026-06-01' LIMIT 1000;`。若 `status` 没进索引，后续每轮都要反复扫描前几轮跳过的记录，越删越慢，且会在二级索引拉出宽范围锁。

**生产黄金标准是“按主键范围切分（Primary Key Chunking）”**：
1. 先查出目标时间段的最小主键 `min_id` 和最大主键 `max_id`；
2. 按固定步长（如 `1000`）推进主键窗口：`WHERE id >= @cur_id AND id < @cur_id + 1000 AND ...`；
3. 单批仅锁极小主键区间、几毫秒即提交释放，程序 `sleep(100ms)` 后推进下一段；若监控到从库延迟升高，可随时自动降速或暂停。

---

## 三、大表批量写入提速 3 级跳：从逐条 INSERT 到 LOAD DATA

再看**大批量写入**（如导入 20 万条对账明细）。最慢写法是代码里 `for` 循环执行 20 万次单行 `INSERT`：默认 `autocommit = ON` 下等于 **20 万次网络往返 + 20 万次 SQL 解析 + 20 万次 Redo/Binlog 刷盘**。按场景逐级提速：

1. **第一级：多值合并 `INSERT` + 小事务提交（业务常规首选）**
   每 **500~1,000 行**合并成一条 `INSERT INTO t (...) VALUES (...), (...);`，网络与刷盘开销降为千分之一。**两个必查参数**：单条 SQL 体积勿超 `max_allowed_packet`（MySQL 8.0/8.4 服务端默认 **64 MiB**，`mysql` 命令行客户端默认 16 MiB）；Java JDBC 调 `executeBatch()` 务必在连接串加上 **`rewriteBatchedStatements=true`**，否则底层依然逐条发包！
2. **第二级：按主键递增顺序写入**
   配合 InnoDB 聚簇索引按主键顺序排列的特性，导入前按主键排好序顺序追加，大幅减少 B+ 树**页分裂**与随机 I/O。
3. **第三级：百万级文件导入直上 `LOAD DATA INFILE`**
   MySQL 8.4 官方手册实测 `LOAD DATA` 通常比常规 `INSERT` **快约 20 倍**，它绕过繁重的 SQL 解析直接流式灌入引擎。**8.0/8.4 安全避坑**：服务端导入受 `secure_file_priv` 目录约束；客户端本地导入 `LOAD DATA LOCAL INFILE` 在 8.0/8.4 默认关闭 **`local_infile = OFF`**，需按需临时开启并管控权限。

> 🔧 **离线灌库大招**：往**全新空实例**初始化灌入数千万行数据时，MySQL 8.0.21+/8.4 支持 `ALTER INSTANCE DISABLE INNODB REDO_LOG` 临时停写重做日志提速（完后务必立刻 `ENABLE`）——但**线上在役库严禁使用**。

---

## 四、SQL 实战与 EXPLAIN 效果对照闭环

下面用 `t_order_log` 表（模拟 1,000 万行）串联反面大删除、主键分批删改与批量写入标准写法：

```sql
-- 1. 建表：自增主键 id + 时间索引 idx_create_time
CREATE TABLE t_order_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志主键ID',
    order_no VARCHAR(32) NOT NULL COMMENT '订单编号',
    action_type TINYINT NOT NULL COMMENT '操作类型：1下单 2支付 3取消',
    is_archived TINYINT NOT NULL DEFAULT 0 COMMENT '归档标记：0未归档 1已归档',
    create_time DATETIME NOT NULL COMMENT '记录时间',
    PRIMARY KEY (id),
    KEY idx_create_time (create_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单操作日志表';

-- 2. 反面教材：单条大事务删 500 万行，引发长锁阻塞、Undo 暴涨与主从延迟
DELETE FROM t_order_log WHERE create_time < '2026-06-01 00:00:00';

-- 3. 生产推荐：先定位主键上下界，再由程序按 1000 步长推进小事务（每批后 sleep 100ms）
SELECT MIN(id) AS min_id, MAX(id) AS max_id
FROM t_order_log WHERE create_time < '2026-06-01 00:00:00'; -- 仅扫二级索引获取主键边界

-- 分批 DELETE / UPDATE 示例（窗口每次顺移 1000，单批仅锁极小主键区间，数毫秒提交）
DELETE FROM t_order_log
WHERE id >= 1 AND id < 1001 AND create_time < '2026-06-01 00:00:00';
UPDATE t_order_log SET is_archived = 1
WHERE id >= 1001 AND id < 2001 AND create_time < '2026-09-01 00:00:00';

-- 4. 批量写入：每 500~1000 行合并为多值 INSERT（单包控制在 max_allowed_packet 内）
INSERT INTO t_order_log (order_no, action_type, create_time) VALUES
('ORD202612240001', 1, '2026-12-24 10:00:01'),
('ORD202612240002', 2, '2026-12-24 10:00:02'); -- 脚本每批拼 500~1000 组并显式提交

-- 5. 百万级 CSV 导入：LOAD DATA 绕过 SQL 解析，提速约 20 倍（需在 secure_file_priv 内）
LOAD DATA INFILE '/var/lib/mysql-files/order_log_202612.csv'
INTO TABLE t_order_log
FIELDS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"'
LINES TERMINATED BY '\n'
(order_no, action_type, create_time); -- 自增主键 id 由引擎按顺序生成
```

用 `EXPLAIN` 对比不同删除方案的执行计划与线上影响，差距一目了然：

```text
-- MySQL 8.0 / 8.4 LTS 大表删除方案 EXPLAIN 与影响对照（1,000 万行删 500 万行）
删除方式                       | 命中索引        | type  | 预估 rows   | 线上锁与主从影响
-------------------------------|-----------------|-------|-------------|-------------------------------
无索引单条大 DELETE            | NULL            | ALL   | ~10,000,000 | 全表锁定，业务大面积 1205 超时
有时间索引单条大 DELETE        | idx_create_time | range | ~5,000,000  | 长事务，Undo 暴涨 + 从库延迟剧增
按主键 1000 行分批 DELETE      | PRIMARY         | range | ~1,000      | 单批 ~5ms 释锁，Undo 恒定，零感知
按月分区直接 DROP PARTITION    | 元数据级释放    | -     | 0           | 秒级完成，磁盘空间直接归还系统
```

---

## 五、信创对照：达梦 DM8 的异同与避坑

切换到信创国产 **达梦数据库 DM8**，“拆小事务防雪崩”的底层逻辑相通，但有 **3 个极易踩中的运维差异**：

1. **`disql` 默认关闭自动提交，极易酿成“隐形大事务”撑爆 `ROLL` 表空间**：与 MySQL 客户端默认 `autocommit=ON` 不同，达梦命令行工具 **`disql` 默认 `AUTOCOMMIT OFF`**（JDBC 等接口默认自动提交）。在 `disql` 跑分批删改若漏写每批 `COMMIT;`（或未设 `SET AUTOCOMMIT ON;`），所有批次会合并成超级未提交事务，迅速撑爆 **`ROLL` 回滚表空间**！同时达梦用 `UNDO_RETENTION`（默认 **90 秒**）保留已提交回滚页（可设 `UNDO_SPACE` 上限触发强制 `PURGE`），大删时须控速防止压垮 `PURGE`；整表清空优先用 `TRUNCATE TABLE` 立即释空间。
2. **支持 `DELETE ... LIMIT`，大表仍建议按主键切分**：DM8 语法原生支持 `DELETE FROM t WHERE ... LIMIT 1000;`，但千万级清理仍推荐按主键范围分批并逐批 `COMMIT`。
3. **百万级导入用 `dmfldr`，紧盯 `DIRECT` 与 `INDEX_OPTION` 两坑**：达梦对标 `LOAD DATA` 的王牌工具是 **`dmfldr`**，默认 **`DIRECT=TRUE`**（直通 B 树装载，极快），但官方文档明确提示：该模式**不处理约束冲突数据**，且 `INDEX_OPTION=1/2` 会在装载前把二级索引置为无效，若意外中断必须重建索引！对已有大表增量灌数且需严格校约束时，建议设 `DIRECT=FALSE`（默认每 `ROWS=50000` 提交）或选 `INDEX_OPTION=3`（追加维护二级索引）。

```sql
-- 1. 达梦 DM8（disql）：核查 ROLL 参数并按主键分批删（每批务必显式 COMMIT）
SELECT PARA_NAME, PARA_VALUE FROM V$DM_INI WHERE PARA_NAME IN ('UNDO_RETENTION', 'UNDO_SPACE');
DELETE FROM T_ORDER_LOG WHERE ID >= 1 AND ID < 1001 AND CREATE_TIME < TIMESTAMP '2026-06-01 00:00:00';
COMMIT; -- disql 默认 AUTOCOMMIT OFF，漏写 COMMIT 会把所有批次合并为超大事务

-- 2. 达梦 DM8：使用 dmfldr 命令行高速装载 CSV（按需设 direct=false 保障约束校验）
-- ./dmfldr userid=SYSDBA/密码@localhost:5236 control='/data/order_log.ctl' direct=false rows=50000
```

---

## 六、今日速记口诀与下篇预告

把今天“大表写删改优化”浓缩成 4 句速记口诀：

1. **大删大改有三害**：长锁拖出 1205 超时、Undo 钉死不敢 `KILL`、单线程回放拖垮主从延迟。
2. **清理切记按主键**：定好主键边界，每批 500~1,000 行小事务提交加短暂休眠；全表清空 `TRUNCATE`，流水归档靠分区 `DROP PARTITION`。
3. **批量写入三级跳**：多值 `INSERT` 控在 `max_allowed_packet` 内、Java 必配 `rewriteBatchedStatements=true`、百万级文件直奔 `LOAD DATA`。
4. **达梦三坑要记牢**：`disql` 默认不自动提交务必每批 `COMMIT`；防爆 `ROLL` 紧盯 `UNDO_RETENTION`；`dmfldr` 认清 `DIRECT` 约束边界与 `INDEX_OPTION` 索引状态。

> 👉 **下篇预告**：今天我们反复提到“刷盘写 Redo、回滚靠 Undo、主从靠 Binlog”，这三大日志到底各管什么？服务器突然断电，已提交的数据为什么一条也不会丢？下一篇 **《SQL 与数据库优化（十四）：断电数据为什么不丢？大白话讲清 Redo Log、Undo Log 与 Binlog 三大日志》**，带你用大白话打通数据库的持久化基石！
