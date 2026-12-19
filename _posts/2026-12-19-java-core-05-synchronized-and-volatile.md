---
layout: post
title: "Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清"
date: 2026-12-19 16:00 +0800
author: onecoder
comments: true
slug: java-core-05-synchronized-and-volatile
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 5
tags: ["Java", "synchronized", "volatile", "并发编程"]
description: "加了 volatile 为何 i++ 仍会算错？synchronized 如今还慢吗？本文讲清并发三大特性、volatile 与锁的边界，以及 JDK 21/25 下锁升级与虚拟线程演进。"
---

上一篇讲完 `ThreadLocal`（线程各自隔离上下文）。但更多时候，多个线程**必须读写同一份共享数据**——如状态开关、访问计数或库存扣减。一碰共享变量，新手常连踩三个坑：

1. 用 `boolean running = true` 当开关停后台线程，主线程改成 `false`，后台线程却死循环停不下来；
2. 给计数器加上 `volatile int count = 0`，8 个线程各累加 10 万次，跑完却常只剩五六十万；
3. 换 `synchronized` 立马准确，却被老注释劝退：“重量级锁太慢，在虚拟线程里还会卡死！”

`volatile` 到底管什么？`synchronized` 如今真慢吗？今天来到 **《Java 核心集合与并发基石系列》第 5 篇**，基于主流 **JDK 21 / JDK 25 LTS**，5 分钟讲清**并发三大特性、`volatile` 边界、现代 JVM 锁升级演进与实战选型**。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇**：[Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南](/java-core-04-threadlocal-memory-leak/)
> - **第 5 篇（本文）**：Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清
> - **第 6 篇（预告）**：Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板

<!--more-->

## 一、先找病根：多线程为何“看不见”又“算不对”？

单线程跑得好好的代码，一上多线程就错乱，根因在于**现代硬件与编译器的两层提速优化（因）**：

- **CPU 高速缓存**：CPU 比主内存快上百倍，每个核自带 L1/L2 缓存，线程平时只读写**缓存副本**，改完未必立刻回写主内存。
- **指令重排序**：只要不改变单线程结果，编译器和 CPU 会重排互不依赖的指令以压榨流水线性能。

Java 用 **JMM（Java Memory Model，Java 内存模型）** 规范这套交互，所有并发踩坑都逃不出三大特性失守（**果**）：
1. **可见性**：线程 A 改完变量，线程 B 能否**立刻看到**？开头停不下来的开关，正是后台线程一直读着自己缓存里的旧值 `true`。
2. **原子性**：一组步骤能否**一口气做完、中间绝不被插队**？看似一行的 `count++`，底层实际拆成“读旧值 → 加 1 → 写回”三步。
3. **有序性**：代码顺序会否因指令重排在多线程下乱套？例如双重检查单例，若不防重排，对象刚分好内存还没初始化完，引用就可能提前暴露。

---

## 二、`volatile` 管什么？为何救不了 `count++`？

`volatile` 是轻量级修饰符，**不加锁、不阻塞线程**，专治**可见性**与**有序性**。底层靠插入**内存屏障（Memory Barrier，禁止越线的硬件栅栏）**生效：写操作后立刻把最新值刷回主存并使其他核缓存失效；读操作前强制回主存拉新值，同时挡住前后指令乱序越界。因此 `volatile boolean running` 立刻治好死循环开关。

那为何加上 `volatile`，`count++` 仍会算少？看两线程的真实时序一眼闭环：

```text
// 复现 volatile count++ 丢计数（主内存初始 count = 100）
时刻   线程 A                       线程 B                       主内存
T1     读 volatile count = 100      读 volatile count = 100      100
T2     本地计算 100 + 1 = 101       本地计算 100 + 1 = 101       100
T3     写回 101 并立刻刷新主存       —                            101
T4     —                            写回 101 并立刻刷新主存       101（覆盖！）
// 两次有效自增最终只加了 1：volatile 管得了看见最新值，管不住中间插队
```

一句点破：**`volatile` 只保证“读到最新值”，管不住别人在“读完到写回”的空档里插队**。它只适合不依赖旧值的独立写（如状态开关、配置引用替换），碰上 `count++` 这类复合操作必须用锁或原子类。

---

## 三、`synchronized` 没你想的那么慢：现代 JDK 锁升级真相

觉得 `synchronized` 慢，多半源于 JDK 1.5 以前的老黄历（每次都陷入内核挂起线程）。从 JDK 6 起，HotSpot 在每个对象的**对象头（Mark Word，存放哈希码、GC 年龄与锁标志的元数据）**里记录锁状态，按竞争烈度动态升级。

**先做一处关键历史纠偏**：许多老文章仍在背“无锁 → 偏向锁 → 轻量级锁 → 重量级锁”，**那是 JDK 8 时代的行为**。偏向锁假设锁总被同一线程反复进出以省掉原子操作，但在现代多核并发下，只要第二线程争抢，撤销偏向锁就会触发昂贵的全局安全点停顿（Safepoint）。因此 **JDK 15（JEP 374）已默认禁用并废弃偏向锁，JDK 18+ 已彻底移除其实现**。

当前 **JDK 21 / JDK 25 LTS** 的真实锁演进路线更干净高效：

```text
// 现代 HotSpot JVM（JDK 21 / 25 LTS）synchronized 锁演进路径
无锁 / JIT 编译优化（锁消除：局部对象直接删锁；锁粗化：循环内多次加锁合并）
   │ 首次加锁 / 线程错峰交替进入（低竞争）
   ▼
轻量级锁（用户态 CAS 原子试探，不切内核态；JDK 23+ 默认新版 LM_LIGHTWEIGHT 锁栈）
   │ 多线程同时撞车、CAS 竞争失败（高竞争）
   ▼
重量级锁（膨胀为 ObjectMonitor 监视器，抢不到的线程挂起让出 CPU，避免空转）
```

因果非常清晰：
- **零竞争**：**JIT（即时编译器）** 发现锁对象未逃逸出方法，直接**锁消除**，零开销。
- **轻度交替**：走**轻量级锁**，靠 **CAS（Compare-And-Swap，比较并交换，CPU 单步原子指令）** 在用户态快速抢占。**JDK 23 起（含最新 LTS JDK 25）** 默认启用新版 `LM_LIGHTWEIGHT` 锁栈，进一步剥离旧式栈帧指针耦合。
- **激烈撞车**：膨胀为 **Monitor（对象监视器）** 重量级锁，未抢到者休眠让出 CPU，反而比死循环空转更省算力。且 `synchronized` 一步包揽**原子性、可见性、有序性**并天然**可重入**。

**顺手破除“虚拟线程不能用 `synchronized`”的旧传言**：在 **JDK 21 LTS** 中，虚拟线程在 `synchronized` 内阻塞确实会**固定（Pinning）**底层载体线程；但 **JDK 24 引入、并在 JDK 25 LTS 正式落地的 JEP 491** 已改由虚拟线程自身持有监视器，阻塞时自由卸载载体线程——**在 JDK 25+ 上，`synchronized` 不再固定虚拟线程**，无需机械改成 `ReentrantLock`（当然，任何锁内仍应避免慢 I/O，减少互斥排队）。

---

## 四、两段精炼代码验证 + 实战选型速查表

第一段代码用现代 JDK `try-with-resources` 线程池复现 `volatile` 丢计数，并与 `synchronized`、`AtomicInteger` 同台对比：

```java
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

public class VolatileVsSyncDemo {
    private static volatile int volatileCount = 0; // 只保可见性，保不住 i++ 原子性
    private static int syncCount = 0;
    private static final Object LOCK = new Object(); // 私有不可变锁，防外部争抢
    private static final AtomicInteger atomicCount = new AtomicInteger(0);

    public static void main(String[] args) {
        int threads = 8, perThread = 100_000;
        // JDK 19+ ExecutorService 实现 AutoCloseable，出 try 块自动等待任务结束
        try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
            for (int t = 0; t < threads; t++) {
                pool.submit(() -> {
                    for (int i = 0; i < perThread; i++) {
                        volatileCount++;              // ❌ 并发下必然少算
                        synchronized (LOCK) {         // ✅ 三大特性一步兜底
                            syncCount++;
                        }
                        atomicCount.incrementAndGet(); // ✅ 无锁 CAS 原子自增
                    }
                });
            }
        }
        System.out.printf("期望=%d | volatile=%d | sync=%d | atomic=%d%n",
                threads * perThread, volatileCount, syncCount, atomicCount.get());
    }
}
```

实测 `volatile` 常在 40 万～65 万波动，而 `synchronized` 与 `AtomicInteger` 稳稳算出 `800000`。

第二段代码给出生产标准模板——`volatile` 管无锁状态开关，私有 `final` 锁管复合状态扣减：

```java
public class SafeWorkerTemplate {
    // ✅ 场景一：一写多读独立开关，volatile 零锁保证立即可见
    private volatile boolean running = true;

    // ✅ 场景二：多变量联动更新必须加锁；严禁锁 String 常量、Integer 或可变引用
    private final Object accountLock = new Object();
    private long balance = 1_000L;
    private int txCount = 0;

    public void stopWorker() { this.running = false; } // 写屏障立即刷主存
    public boolean isRunning() { return running; }     // 读屏障强制拉最新值

    public boolean deduct(long amount) {
        if (amount <= 0) return false; // 参数校验放在锁外，压缩持锁时间
        synchronized (accountLock) {
            // 仅包裹共享状态的检查与修改，严禁在锁内发起 HTTP/RPC 慢 I/O
            if (balance < amount) return false;
            balance -= amount;
            txCount++;
            return true;
        }
    }
}
```

日常并发选型，按这张速查表 3 秒拍板：

| 并发工具 | 保障特性 | 核心适用场景 | 避坑红线 |
| :--- | :--- | :--- | :--- |
| **`volatile`** | 可见性、有序性（**不保原子性**） | 状态开关、只读配置切换、单例防重排 | 严禁用于 `i++` 等依赖旧值的复合计算 |
| **`Atomic*` / `LongAdder`** | 单变量三大特性 | 并发计数、限流统计、序列号生成 | 仅管单变量；多字段联动仍需加锁 |
| **`synchronized`** | **三大特性全兜底**、自动释锁 | 绝大多数临界区互斥、多字段联动 | 锁 `private final` 对象；禁锁内慢 I/O；JDK 25+ 虚拟线程无固定顾虑 |
| **`ReentrantLock`** | 三大特性 + 高级控制 | 需要**超时拿锁**、**可中断**、**公平锁**或多条件队列 | 必须在 `finally` 手动 `unlock()`，漏写必死锁 |

---

## 小结与下篇预告

记住三条核心结论，并发同步彻底闭环：
1. **看清边界**：`volatile` 只保可见性与有序性，救不了 `i++`；多步复合更新必用原子类或锁。
2. **刷新认知**：偏向锁已在 JDK 15 废弃、JDK 18+ 移除，现代 JVM 走“无锁/编译优化 → 轻量级锁（JDK 23+ 新版锁栈） → 重量级锁”；**JDK 25 LTS（JEP 491）** 更终结了虚拟线程固定痛点，日常互斥放心首选 `synchronized`。
3. **写锁铁律**：永远锁在 `private final` 私有不可变对象上，缩小锁粒度，切忌锁内慢 I/O。

> 👉 **下篇预告**：上面实验顺手用到了线程池，但生产里盲目调 `Executors.newFixedThreadPool` 为何会直接打爆内存？下一篇进入 **《Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板》**，带你把线程池配得又稳又快，欢迎继续追更！
