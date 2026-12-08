---
layout: post
title: "JDK 21/25 现代并发（二）：虚拟线程 Pinning 排查、JDK 24 JEP 491 与 ScopedValue 改造"
date: 2026-12-08 10:00 +0800
author: onecoder
comments: true
slug: java-concurrency-02-pinning-diagnosis-jep491-scopedvalue
categories: ["Java技术研究", "JDK 21/25 现代并发系列"]
series: "JDK 21/25 现代并发系列"
series_order: 2
tags: ["Java", "JDK24", "JEP491", "虚拟线程", "ScopedValue"]
description: "《JDK 21/25 现代并发系列》第 2 篇：用大白话讲透虚拟线程遇 synchronized 钉住（Pinning）的根因、JFR 线上排查命令、JDK 24 JEP 491 无钉住演进，以及禁用池化与 JDK 25 ScopedValue 替代 ThreadLocal 实战改造。"
---

上一篇用一行配置开启了虚拟线程，靠着“等 IO 就卸载让座”的 M:N 调度轻松扛住上万并发。可真迁到老业务里压测，不少团队都撞上过一个怪事：**吞吐没涨反跌，甚至服务突然“假死”——既不报错也没异常，新请求就是卡死不动！**

问题多半出在两个老习惯上：一是代码或旧依赖里的 **`synchronized`** 把虚拟线程死死“钉”在了底层线程上；二是沿用线程池和 **`ThreadLocal`** 引发了内存暴涨与上下文串味。今天顺着完整因果链逐个排雷：

> 📚 **《JDK 21/25 现代并发系列》连载目录**
> - **第 1 篇**：[JDK 21/25 现代并发（一）：虚拟线程 M:N 调度原理与高并发 IO 适用边界](/java-concurrency-01-virtual-threads-mn-scheduling/)
> - **第 2 篇（本文）**：JDK 21/25 现代并发（二）：虚拟线程 Pinning 排查、JDK 24 JEP 491 与 ScopedValue 改造
> - **第 3 篇（预告）**：JDK 21/25 现代并发（三）：CompletableFuture 共用池死锁根因与线程池三层隔离设计

<!--more-->

## 一、先看痛点：为什么一段 `synchronized` 能拖垮虚拟线程？

虚拟线程能以少博大，前提是遇到查库、调接口等阻塞 IO 时，能从真实操作系统线程——**载体线程（Carrier Thread）**上卸载（Unmount），把工位腾给别的虚拟线程。

但在 **JDK 21–23** 中，只要虚拟线程进了 `synchronized` 块并在里面阻塞 IO，“让座”就会当场失灵。这叫 **Pinning（载体线程钉住，大白话就是“人去等快递，却霸着工位不下车”）**。

**底层到底卡在哪？** 卡在 `synchronized` 底层用的 **Monitor（监视器锁，就像“写着持有人名字的门禁卡”）**：
1. JDK 21–23 把门禁卡登记在**载体线程**名下，而不是虚拟线程自己名下；
2. 若允许虚拟线程拿着锁卸载，调度器立刻把另一条虚拟线程挂到同一载体线程上，JVM 就会误认新人也持有这把锁，互斥安全直接崩塌；
3. 为了保安全，JVM 只能把该虚拟线程**钉死**在载体线程上，直到阻塞结束并释放锁。

后果极致命：8 核机器默认只有 **8 条载体线程**。只要同时有 8 个请求卡在 `synchronized` 里的 200 ms 慢 IO 上（哪怕锁的是 8 个互不冲突的对象），**全部载体线程瞬间被占满**，上万排队请求无车可坐，M:N 调度当场退化成“8 线程阻塞池”，嵌套抢锁时更会酿成全站假死。

---

## 二、线上排查：弃用过时参数，用 JFR 揪出钉住凶手

怎么查自己代码或老旧 Jar 包（如早期 JDBC 驱动）有没有触发 Pinning？

先避一个全网高频老坑：**别再配 `-Djdk.tracePinnedThreads=full`！** 它是 JDK 21 早期临时开关，不仅在临界区打印堆栈易加剧卡顿，还漏抓抢锁等待和 `Object.wait()`，**JDK 24 起已被官方彻底移除（命令行传了也静默失效）**。

跨 JDK 21/25 的生产标准武器，是 JVM 内置低开销“黑匣子”——**JFR（JDK Flight Recorder，飞行记录仪）**。它的 `jdk.VirtualThreadPinned` 事件默认开启、阈值 **20 毫秒**，超限即记下耗时、原因与完整堆栈。线上无需重启，两条命令直击凶手：

```bash
# 1. 对运行中进程在线抓取 60 秒 JFR 记录（低开销，适合压测或线上排查）
jcmd <PID> JFR.start name=pin_check duration=60s filename=/tmp/pinning.jfr

# 2. 只过滤打印钉住事件，直出耗时、原因与业务源码堆栈
jfr print --events jdk.VirtualThreadPinned /tmp/pinning.jfr

# 3. 若 JFR 无报警但吞吐仍暴跌，导出 JSON 堆栈排查本地阻塞文件 IO
jcmd <PID> Thread.dump_to_file -format=json /tmp/vt-dump.json
```

拿到 `jfr print` 的结果后，重点盯住四个字段就能一眼破案：`duration` 看钉了多少毫秒、`pinnedReason` 看钉住原因、`carrierThread` 看占死了哪条 `ForkJoinPool` 载体线程，再顺着 `stackTrace` 直接锁定具体哪行代码或老依赖。

---

## 三、如何根治：JDK 21 换锁急救 vs JDK 24 JEP 491 破局

### 1. JDK 21–23 过渡方案：用 `ReentrantLock` 替掉锁内 IO

若线上仍在跑 JDK 21，把包住慢 IO 的 `synchronized` 换成 **`ReentrantLock`（可重入锁，纯 Java 并发工具类）** 即可解套。它登记持锁者认的是**虚拟线程对象本身**，遇阻塞照常卸载；同时把旧版驱动（如 PostgreSQL JDBC 升至 42.6.0+）升到无 `synchronized` 阻塞的新版。

下面这段极简代码用 16 个各自休眠 200 ms 的并发任务对比两种锁，直观跑通闭环：

```java
import java.time.Duration;
import java.util.concurrent.Executors;
import java.util.concurrent.locks.ReentrantLock;

public class PinningCompareDemo {
    public static void main(String[] args) {
        // 分别用 synchronized 与 ReentrantLock 执行 16 个并发慢 IO 任务
        runCase("synchronized 块内阻塞", true);
        runCase("ReentrantLock 锁内阻塞", false);
    }

    private static void runCase(String label, boolean useSync) {
        long start = System.currentTimeMillis();
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < 16; i++) {
                final Object monitor = new Object();      // 各持独立锁，彼此本无竞争
                final ReentrantLock lock = new ReentrantLock();
                pool.submit(() -> {
                    if (useSync) {
                        synchronized (monitor) {
                            mockIo(); // JDK 21~23 钉死载体线程；JDK 24+ 自由卸载
                        }
                    } else {
                        lock.lock();
                        try { mockIo(); }                 // 全版本均可正常卸载
                        finally { lock.unlock(); }        // 放 finally 防锁泄漏
                    }
                });
            }
        }
        System.out.printf("[%s] 耗时：%d ms%n", label, System.currentTimeMillis() - start);
    }

    private static void mockIo() {
        try { Thread.sleep(Duration.ofMillis(200)); }     // 模拟 200ms 阻塞网络等待
        catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }
}
```

在 4 核机器（4 条载体线程）上实测：
- **JDK 21**：`synchronized` 组哪怕 16 把锁互不冲突，也只能 4 个一批排队硬等，耗时飙至 **800 ms+**；`ReentrantLock` 组全员同时卸载，仅需约 **210 ms**。
- **JDK 24 / JDK 25 LTS**：两组均约 **210 ms**——这正是 JEP 491 的威力。

### 2. JDK 24 JEP 491（已合入 JDK 25 LTS）：JVM 底层根治与残余边界

要求全行业重写老库里的 `synchronized` 并不现实，因此 **JDK 24 通过 JEP 491 重构了对象监视器**——直接把门禁卡记在**虚拟线程自己名下**，与载体线程彻底解耦。升至 **JDK 25 LTS** 后，`synchronized` 内阻塞 IO、抢锁排队及 `Object.wait()` 均能自由卸载。

但升级后仍须盯紧下表这 **3 个残余钉住边界**，上线压测依然要跑一遍 JFR：

| 阻塞场景 | JDK 21–23 | JDK 24+ / 25 LTS | 生产应对建议 |
| :--- | :--- | :--- | :--- |
| `synchronized` 内阻塞 / `Object.wait()` | 钉住 | **已根治，正常卸载** | 优先升 JDK 25；留 21 则换 `ReentrantLock` |
| **原生回调（JNI / FFM 帧在栈上）** | 钉住 | **仍会钉住** | 隔离到独立平台线程池执行 |
| **类加载 / 静态块 `static {}` 阻塞** | 钉住 | **仍会钉住** | 启动预热，严禁静态块里发网络调用 |
| **Linux 本地阻塞文件 IO** | 钉住 | **仍会钉住（JFR 不报）** | 大文件读写交平台池，用 `jcmd` 堆栈排查 |

---

## 四、配套改造双坑：禁用池化与 `ScopedValue` 替代 `ThreadLocal`

解决了 Pinning，不少团队一上线还是被内存告警和上下文串味搞崩了——根因在于还在拿老的“平台线程习惯”套虚拟线程。下面两项改造必须同步落地：

### 1. 为什么虚拟线程坚决不要“池化”？

传统平台线程要池化，是因为每条占 1 MB 栈内存、建一次太贵，只能复用老线程。虚拟线程只占几百字节、微秒级创建，天生是**“一任务一线程、用完即弃”**。硬塞进固定池复用，不仅白丢并发能力，还易把上一请求的残留状态串给下一请求。记住铁律：**坚持 `newVirtualThreadPerTaskExecutor()`；护下游并发用 `Semaphore`（信号量），绝不用池子限流。**

### 2. `ThreadLocal` 为何变炸弹？用 JDK 25 `ScopedValue` 替代

以前 Web 服务用 **`ThreadLocal`（线程局部变量，即每条线程私人的储物柜）** 存 `traceId` 或租户 ID，200 条平台线程每人 10 KB 共 2 MB，毫无压力。切到虚拟线程后，三颗雷瞬间引爆：
- **内存爆炸**：高峰期挂起 10 万条虚拟线程，各建一份 `ThreadLocalMap` 副本，光储物柜就吞掉 **1 GB 堆内存**，拖垮 GC（垃圾回收）；
- **生命周期失控**：代码随处可 `set()` 篡改，漏写 `remove()` 即留内存泄漏隐患；
- **子线程拷贝重**：用 `InheritableThreadLocal` 传子线程时，每开一个都要复制整张 Map。

**JDK 25 通过 JEP 506 将 `ScopedValue`（作用域值）正式转正**（无需预览参数）。它相当于一张**“带自动有效期、全链路只读的通行证”**：入口绑一次，下游随时 `get()`，**走出代码块自动销毁**，彻底告别手写 `remove()`；配合结构化并发开子虚拟线程时更实现**零拷贝共享**。下面用 JDK 25 正式版 API 走通上下文改造：

```java
public class ScopedValueContextDemo {
    // 1. 声明为 static final 键，初始在所有线程中均处于“未绑定”状态
    private static final ScopedValue<String> TRACE_ID = ScopedValue.newInstance();
    private static final ScopedValue<String> TENANT_ID = ScopedValue.newInstance();

    public static void main(String[] args) throws Exception {
        // 2. 入口链式绑定多个不可变值，call() 支持返回值并抛出异常
        String reply = ScopedValue.where(TRACE_ID, "trace-2026-001")
                .where(TENANT_ID, "tenant-A")
                .call(ScopedValueContextDemo::handleOrder);

        System.out.println("响应结果：" + reply);
        // 3. 离开 call() 后绑定自动销毁，杜绝忘写 remove() 引发的泄漏
        System.out.println("退出后是否绑定：" + TRACE_ID.isBound()); // false
    }

    private static String handleOrder() {
        // 下游无需层层传参，直接读取当前作用域绑定的只读值
        String outer = TRACE_ID.get() + "@" + TENANT_ID.get();

        // 子流程如需临时换租户，只能嵌套新作用域；出内层自动恢复 tenant-A
        ScopedValue.where(TENANT_ID, "tenant-AUDIT").run(() ->
                System.out.println("审计子流程租户：" + TENANT_ID.get()));

        // JDK 25 避坑：orElse(null) 会抛空指针，判空请先用 isBound()
        String safe = TENANT_ID.isBound() ? TENANT_ID.get() : "default";
        return "完成[" + outer + "]，恢复后=" + safe;
    }
}
```

运行后依次输出：`审计子流程租户：tenant-AUDIT` → `响应结果：完成[trace-2026-001@tenant-A]，恢复后=tenant-A` → `退出后是否绑定：false`。可见内层改绑不影响外层，走出 `call()` 瞬间自动清理，彻底闭环。

落地切记两点：其一，旧教程里的 `runWhere()` / `callWhere()` 已在 JDK 24 移除，JDK 25 正式版统一用 `ScopedValue.where(...).run/call(...)`，且 `orElse(null)` 会抛 `NullPointerException`；其二，`ScopedValue` 专治**入口写入、链路只读传递**，若单线程内确实要反复改写局部可变状态，`ThreadLocal` 仍保留，只是切忌往里塞大对象当缓存。

---

## 小结与下篇预告

串联全篇因果闭环，记住四条落地准则：
1. **懂病根**：JDK 21–23 的 `synchronized` 锁归属绑在载体线程上，锁内慢 IO 会触发 **Pinning** 堵死全站；
2. **会抓鬼**：弃用已移除的 `-Djdk.tracePinnedThreads`，用 **JFR `jdk.VirtualThreadPinned`** 线上精准定位；
3. **知边界**：升 **JDK 25 LTS（含 JEP 491）** 根治 `synchronized` 钉住，但仍须防范原生回调、静态块与阻塞文件 IO；
4. **改习惯**：坚决**禁用虚拟线程池化**（限流用 `Semaphore`），用 JDK 25 正式版 **`ScopedValue`** 替掉请求上下文 `ThreadLocal`。

> 👉 **下篇预告（第 3 篇 · 系列收官）**：虚拟线程并非并发全部——许多老系统里频频酿成雪崩的，反而是随手写下的 `CompletableFuture.supplyAsync()` 挤爆全局 `ForkJoinPool.commonPool()` 引发的**隐蔽线程池死锁**！本周四 10:00，迎来系列收官篇 **《JDK 21/25 现代并发（三）：CompletableFuture 共用池死锁根因与线程池三层隔离设计》**。
