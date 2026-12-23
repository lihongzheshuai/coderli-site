---
layout: post
title: "Java 核心基石（九）：通俗看懂 JVM 运行时内存结构与 4 种常见 OOM 排查思路"
date: 2026-12-23 16:00 +0800
author: onecoder
comments: true
slug: java-core-09-jvm-memory-and-oom-basics
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 9
tags: ["Java", "JVM", "OOM", "内存模型", "排障"]
description: "线上突发 OutOfMemoryError 却只会盲目调大 -Xmx？本文基于 JDK 21/25 LTS，用餐厅后厨类比讲清堆、栈、元空间与直接内存，再逐一拆解 4 种常见 OOM 的触发根因与排查起手式。"
---

凌晨收到 **`OutOfMemoryError`（简称 OOM，内存溢出）** 告警，很多人第一反应是把 `-Xmx` 翻倍重启——结果没多久照样崩，甚至堆监控才用 30% 进程就直接挂了。

根源在于：**JVM（Java 虚拟机）的内存并不只有“堆”**。不搞清各块内存装什么，盲调 `-Xmx` 就像“厨房漏水却把客厅水桶换大”。本文基于 **JDK 21 / JDK 25 LTS**，先用生活类比画清 4 大核心内存区，再按 **“因与卡点 → 排查起手式（果）”** 讲透 4 种常见 OOM。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇**：[Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南](/java-core-04-threadlocal-memory-leak/)
> - **第 5 篇**：[Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清](/java-core-05-synchronized-and-volatile/)
> - **第 6 篇**：[Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板](/java-core-06-threadpoolexecutor-guide/)
> - **第 7 篇**：[Java 核心基石（七）：CompletableFuture 异步编排实战——接口聚合耗时从 900ms 压到 300ms](/java-core-07-completablefuture-orchestration/)
> - **第 8 篇**：[Java 核心基石（八）：Java 异常处理、Optional 与 Stream 流实战中的 7 个高频踩坑](/java-core-08-exception-optional-stream-pitfalls/)
> - **第 9 篇（本文）**：Java 核心基石（九）：通俗看懂 JVM 运行时内存结构与 4 种常见 OOM 排查思路
> - **第 10 篇（预告）**：Java 核心基石（十）：大对象、字符串拼接与序列化——Java 业务代码立竿见影的性能优化清单

<!--more-->

## 一、用“餐厅后厨”看懂 JVM 4 大核心内存区

把运行中的 Java 服务想象成一家**餐厅后厨**，线上真正出故障的内存就这 **4 块**（程序计数器与本地方法栈极少成为日常排障主角）：

1. **堆（Heap）= 公共食材大仓库**：全线程共享，`new` 出来的业务对象、数组和字符串池都放这儿。它是 **GC（Garbage Collection，垃圾回收，自动清理无用对象）** 主战场。在 **JDK 21 / JDK 25 LTS** 下默认用 **G1 回收器**，默认最大堆约为内存的 25%（容器环境推荐 `-XX:MaxRAMPercentage=70.0`）。
2. **虚拟机栈（JVM Stack）= 厨师专属操作台**：每条**平台线程（1:1 绑定系统内核线程）**独享一块私有栈（Linux 默认 `-Xss1m`），存放方法调用的**栈帧（局部变量与调用位置）**。死递归会报 `StackOverflowError`；疯狂建线程则会挤爆系统内存。注：**JDK 21 转正、JDK 25 完善的虚拟线程**将栈帧按需动态存在堆里，不再死占 1 MB 原生栈。
3. **元空间（Metaspace）= 墙上菜谱图纸区**：存类定义与方法字节码等**类元数据**。早年 JDK 7 叫 **PermGen（永久代）** 挤在堆里；JDK 8 至 **JDK 21/25** 改为元空间，直接用**本地内存（Native Memory，堆外系统内存）**。暗坑：`-XX:MaxMetaspaceSize` **默认无上限**（`-XX:MetaspaceSize` 只是约 21 MB 的首次回收阈值），一旦类泄漏会把整台容器吃垮。
4. **直接内存（Direct Memory）= 码头直运装卸区**：Netty 或大文件 I/O 通过 `ByteBuffer.allocateDirect()` 在堆外划缓冲区，省去“内核 ↔ 堆”二次拷贝，上限 `-XX:MaxDirectMemorySize` 默认约等于 `-Xmx`。它虽在堆外，却依赖堆里的小壳对象被 GC 清理后才释放。

| 内存区域 | 后厨类比 | 存放内容 | 关键参数（JDK 21/25 默认） | 溢出典型报错 |
| :--- | :--- | :--- | :--- | :--- |
| **堆（Heap）** | 公共大仓库 | 对象实例、数组、字符串池 | `-Xms`/`-Xmx`（约 25% 内存） | `OOM: Java heap space` |
| **虚拟机栈** | 厨师操作台 | 线程私有栈帧、局部变量 | `-Xss`（Linux 默认 1 MB） | `StackOverflowError` / `unable to create native thread` |
| **元空间** | 菜谱图纸区 | 类元数据、方法字节码 | `-XX:MaxMetaspaceSize`（无上限） | `OOM: Metaspace` |
| **直接内存** | 码头装卸区 | NIO/Netty 堆外直接缓冲 | `-XX:MaxDirectMemorySize`（约 `-Xmx`） | `OOM: Direct buffer memory` |

---

## 二、4 种常见 OOM 的触发根因与排查起手式

遇到 `OutOfMemoryError`，**先看冒号后的后缀**，直接锁定案发现场：

### 1. `Java heap space`（堆内存溢出）
- **因与卡点**：分“突发大对象”（如不分页一次查出几十万条订单塞进 `List`）和“慢性泄漏”（如静态 `Map` 只进不出，或线程池 `ThreadLocal` 忘 `remove()` 导致对象一直被引用、GC 清不掉）。
- **起手式（果）**：启动必加 `-XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/logs/oom.hprof` 崩时自动留档；进程未死时用现代工具 `jcmd <pid> GC.heap_dump /tmp/heap.hprof` 导出快照，放进 **Eclipse MAT** 看 **Dominator Tree（支配树，按内存占比排序的对象榜）** 揪出大户。根治靠分页流式读写、缓存设容量上限与过期时间。

### 2. `Metaspace`（元空间溢出）
- **因与卡点**：堆很空闲却报错，通常是运行期**不停动态生成新类**且对应的**类加载器（ClassLoader）**未释放，例如高频循环反复建动态代理、脚本引擎（如 Groovy）每次重新编译新类、或热部署残留旧加载器。
- **起手式（果）**：上线必加防爆阀 `-XX:MaxMetaspaceSize=256m`（大服务设 `512m`），防止触发 Linux OOM Killer 强杀进程；排障用 `jcmd <pid> VM.metaspace show-loaders` 或 **Arthas 4.3.x** 的 `classloader` 定位暴涨的加载器，代码侧改为缓存复用代理类与脚本实例。

### 3. `Direct buffer memory`（直接内存溢出）
- **因与卡点**：**JDK 21 / JDK 25** 会明确打印 `Cannot reserve X bytes of direct buffer memory (allocated: ..., limit: ...)`。常见两坑：一是 Netty `ByteBuf` 用完漏调 `release()`；二是**堆很空长期不 GC**，废弃的 `DirectByteBuffer` 壳对象没回收，释放钩子（`Cleaner`）不触发——若启动参数抄了老文章加了 **`-XX:+DisableExplicitGC`**，更会把 JDK 兜底抢救的 `System.gc()` 直接掐断！
- **起手式（果）**：先删 `-XX:+DisableExplicitGC`（G1 下担心停顿可改 `-XX:+ExplicitGCInvokesConcurrent` 并发回收）；加 `-XX:NativeMemoryTracking=summary`（**NMT，本地内存追踪**），用 `jcmd` 打基线对比增量；代码侧用池化复用并成对释放，JDK 22+/25 新项目还可用 **FFM API（`Arena`）** 配合 `try-with-resources` 即时释放。

### 4. `unable to create native thread`（无法创建本地线程）
- **因与卡点**：不是堆满，而是**操作系统拒绝建新线程**。常因循环 `new Thread()` 或在方法里新建线程池忘 `shutdown()`，导致线程数撞上系统配额（`ulimit -u`、容器 `pids.max`）或耗尽剩余原生内存。
- **起手式（果）**：立刻用 `jcmd <pid> Thread.print` 导出线程栈，统计重复前缀线程（如冒出上万条 `pool-*-thread-1` 即局部池泄漏），并核查 `ulimit -u`。根治靠复用全局有界线程池；**JDK 21/25** 阻塞 I/O 场景推荐直接换**虚拟线程**。

---

## 三、动手闭环：内存体检代码与 `jcmd` 排障模板

下面用一段零依赖的 **JDK 21/25** 代码实时打印堆、元空间、直接内存与线程数，并申请 4 MB 堆外缓冲验证“堆不动、堆外涨”的现象：

```java
import java.lang.management.*;
import java.nio.ByteBuffer;

public class JvmMemorySnapshotDemo {
    private static final long MB = 1024L * 1024; // 1 MB 字节数常量

    public static void main(String[] args) {
        printMetrics("申请前");
        // 申请 4MB 直接内存（位于堆外，不计入 Heap）
        ByteBuffer buf = ByteBuffer.allocateDirect(4 * 1024 * 1024);
        buf.putInt(0, 2026); // 实际写入，触发物理内存页分配
        printMetrics("申请4MB堆外后");
        if (buf.getInt(0) != 2026) throw new AssertionError(); // 保持强引用防提前回收
    }

    private static void printMetrics(String stage) {
        // 1. 堆内存已用与上限
        MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
        // 2. 元空间已用大小
        long metaMb = ManagementFactory.getMemoryPoolMXBeans().stream()
                .filter(p -> p.getName().contains("Metaspace"))
                .findFirst().map(p -> p.getUsage().getUsed() / MB).orElse(0L);
        // 3. 直接内存已用字节与块数
        BufferPoolMXBean direct = ManagementFactory.getPlatformMXBeans(BufferPoolMXBean.class)
                .stream().filter(p -> "direct".equals(p.getName())).findFirst().orElse(null);
        // 4. 当前活跃平台线程数
        int threads = ManagementFactory.getThreadMXBean().getThreadCount();

        System.out.printf("[%s] 堆=%dMB/%dMB | 元空间=%dMB | 直接内存=%dMB(%d块) | 线程=%d%n",
                stage, heap.getUsed() / MB, heap.getMax() / MB, metaMb,
                direct == null ? 0 : direct.getMemoryUsed() / MB,
                direct == null ? 0 : direct.getCount(), threads);
    }
}
```

运行验证：两次输出间堆内存几乎不变，而直接内存实打实增加了 `4MB(1块)`——这就是只盯堆监控漏掉堆外泄漏的直观原因。

最后附一份可直接复用的 **JDK 21/25 容器保底启动参数 + `jcmd` 排障起手式**：

```bash
# 1. JDK 21/25 容器生产保底参数（切忌盲加 -XX:+DisableExplicitGC）
java -XX:MaxRAMPercentage=70.0 -XX:MaxMetaspaceSize=256m -XX:MaxDirectMemorySize=256m \
     -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/var/log/app/oom.hprof \
     -XX:NativeMemoryTracking=summary -jar app.jar

# 2. 4 类 OOM 对应的 jcmd 排查起手式（单工具覆盖旧版 jmap/jstack）
jcmd <pid> GC.heap_dump /tmp/heap.hprof    # 查 Heap：导出快照交 Eclipse MAT 分析
jcmd <pid> VM.metaspace show-loaders       # 查 Metaspace：找出类数量暴涨的加载器
jcmd <pid> VM.native_memory baseline       # 查 Direct/堆外：先打基线
jcmd <pid> VM.native_memory summary.diff   # 隔几分钟看增量，锁定堆外泄漏模块
jcmd <pid> Thread.print > /tmp/threads.txt # 查 native thread：统计激增的线程名
```

线上需交互式实时诊断时，也可搭配 **Arthas 4.3.x** 的 `memory` 与 `classloader` 命令快速确认。

---

## 小结与下篇预告

下次再遇 OOM，别急着调大 `-Xmx`，按三步闭环：
1. **看后缀定区域**：`heap` 查大对象与泄漏、`Metaspace` 查动态类、`Direct` 查堆外释放与显式 GC 参数、`native thread` 查线程泄漏。
2. **上线必埋防爆阀**：`-XX:+HeapDumpOnOutOfMemoryError` 与 `-XX:MaxMetaspaceSize` 缺一不可。
3. **优先用 `jcmd`**：一个命令打通堆转储、元空间、NMT 增量与线程快照。

> 👉 **下篇预告**：摸清了 JVM 内存结构，回到日常写业务代码，哪些不起眼的写法正在疯狂制造临时对象与 GC 压力？系列收官篇 **《Java 核心基石（十）：大对象、字符串拼接与序列化——Java 业务代码立竿见影的性能优化清单》** 即将上线，欢迎继续追更！
