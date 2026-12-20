---
layout: post
title: "Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板"
date: 2026-12-20 16:00 +0800
author: onecoder
comments: true
slug: java-core-06-threadpoolexecutor-guide
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 6
tags: ["Java", "线程池", "ThreadPoolExecutor", "并发编程"]
description: "为什么生产禁调 Executors 默认工厂？核心线程满了竟不立刻扩容？本文用银行柜台模型讲透 ThreadPoolExecutor 7 大参数、提交流程，并附 JDK 21/25 生产级有界线程池模板。"
---

上一篇末尾留了个伏笔：做实验时我们随手用过 `Executors.newFixedThreadPool`。可一到生产，不少团队都栽过两套跟头：

1. 导出或发消息随手调 `Executors.newFixedThreadPool(8)`，大促下游一慢，堆内存飙升直接 **OOM（OutOfMemoryError，内存溢出）** 宕机；
2. 改成手动 `new ThreadPoolExecutor` 配 `16` 个最大线程，压测却始终只有 `4` 条在跑，其余 `12` 条一动不动。

为何必须用线程池？`Executors` 藏着什么坑？核心线程满了为何不立刻扩容？今天进入 **《Java 核心集合与并发基石系列》第 6 篇**，基于主流 **JDK 21 / JDK 25 LTS**，用 **银行营业厅** 模型 5 分钟讲透 **`ThreadPoolExecutor` 7 大参数、提交流程与生产配置模板**。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇**：[Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南](/java-core-04-threadlocal-memory-leak/)
> - **第 5 篇**：[Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清](/java-core-05-synchronized-and-volatile/)
> - **第 6 篇（本文）**：Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板
> - **第 7 篇（预告）**：Java 核心基石（七）：CompletableFuture 异步编排实战——接口聚合耗时从 900ms 压到 300ms

<!--more-->

## 一、先找病根：为何要用线程池？又为何禁用 `Executors`？

先说**为何池化（因）**：传统 Java **平台线程（Platform Thread）** 与操作系统内核线程一对一绑定，每条默认占用约 1 MB 栈内存，且频繁创建销毁和切换代价极高。若每个请求都 `new Thread()`，并发稍高就会把内存和 CPU 调度打崩。**线程池的核心就是“养一批常驻工人反复接单”**——复用线程、限制并发上限、用队列缓冲突发流量。

那为何主流规范严禁生产直接调 `Executors` 传统工厂方法？因为它们底层暗藏两颗**无界炸弹（卡点 → 果）**：
- **`newFixedThreadPool` / `newSingleThreadExecutor`**：底层塞入**无界 `LinkedBlockingQueue`**（默认容量 `Integer.MAX_VALUE`，约 **21 亿**）。下游一卡慢，任务无限堆积在堆里，迟早 **OOM**。
- **`newCachedThreadPool` / `newScheduledThreadPool`**：允许创建的 `maximumPoolSize` 高达 **`Integer.MAX_VALUE`**。流量洪峰瞬间拉起海量系统线程，耗尽内存或系统线程上限，同样 **OOM**。

**顺手划清 JDK 21/25 虚拟线程边界**：JDK 21 正式落地、JDK 25 LTS 更加成熟的 `Executors.newVirtualThreadPerTaskExecutor()` 是例外——它创建的是 JVM 调度的轻量**虚拟线程（阻塞 I/O 时自动让出载体线程）**，官方明确要求**高并发阻塞 I/O 直接一任务一虚拟线程，切勿池化虚拟线程**（下游限流改用 `Semaphore` 信号量或连接池）。但在 **CPU 密集计算、严格背压排队与统一监控** 场景，手动配置有界 `ThreadPoolExecutor` 仍是生产主力。

---

## 二、银行柜台模型：讲透 7 大参数与反直觉的执行顺序

把 `ThreadPoolExecutor` 看成一家**银行营业厅**，7 个构造参数一目了然：

1. **`corePoolSize`（核心线程数）**：**常驻窗口**，默认建好后长期保留。
2. **`workQueue`（阻塞队列）**：**大厅候客区**，常驻窗口全忙时新顾客先领号排队（生产**必须有界**，如 `ArrayBlockingQueue`）。
3. **`maximumPoolSize`（最大线程数）**：**常驻 + 临时加班窗口的总上限**，只有候客区坐满才开加班窗。
4. **`keepAliveTime` + `unit`（存活时间与单位）**：**临时工下班时限**，加班窗闲置超时自动撤掉省资源。
5. **`threadFactory`（线程工厂）**：**工牌机**，给线程起带业务前缀的名字（如 `order-export-1`），线上查日志和 `jstack` 快照一眼认出归属，绝不用默认的 `pool-1-thread-1`。
6. **`handler`（拒绝策略）**：**满员兜底预案**，窗口和候客区全满时如何处理新任务。

看懂下面这条**真实提交流程**，开头“配了 16 条最大线程却只有 4 条在跑”的疑惑立刻解开：

```text
// ThreadPoolExecutor 任务提交四步流转（核心原则：先排队，队满再扩容！）
新任务提交
  ├─ ① 线程数 < corePoolSize？     ─是─▶ 新建核心线程执行（常驻窗口接单）
  ├─ ② workQueue 未满？           ─是─▶ 入队排队（大厅候客，此时绝不扩容！）
  ├─ ③ 线程数 < maximumPoolSize？ ─是─▶ 新建非核心应急线程执行（开加班窗）
  └─ ④ 窗口与候客区全满           ────▶ 触发 RejectedExecutionHandler 拒绝策略
```

因果很直白：**新建系统线程远比往内存队列塞任务贵**，所以 JDK 刻意**先排队、排不下再开应急线程**。一旦误配无界队列，第 ② 步永不填满，第 ③ 步最大线程数和第 ④ 步拒绝策略形同虚设。

满载时，JDK 内置 4 种拒绝策略（也可自定义）：

| 拒绝策略 | 满载后的处理动作 | 适用场景与避坑提示 |
| :--- | :--- | :--- |
| **`AbortPolicy`（默认）** | 抛 `RejectedExecutionException` | 核心交易，需立刻感知过载并告警降级 |
| **`CallerRunsPolicy`** | 退回**调用方线程**亲自执行 | 温和背压、不丢任务；Web 入口慎用防拖死 Tomcat 线程 |
| **`DiscardPolicy`** | 静默丢弃新任务，不报错 | 非核心埋点、无关紧要的统计 |
| **`DiscardOldestPolicy`** | 踢掉队头最老任务，塞入新任务 | 只关心最新状态或实时行情推送 |

---

## 三、两段代码走通闭环：流转验证 + 生产配置模板

第一段代码用 `core=2、max=4、queue=2` 验证四步流转（同时最多承接 `2 核心 + 2 排队 + 2 应急 = 6` 个任务，第 7 个触发拒绝）：

```java
import java.util.concurrent.*;

public class ThreadPoolFlowDemo {
    public static void main(String[] args) throws InterruptedException {
        // JDK 21/25 标准写法：自动生成带业务前缀的平台线程名 demo-worker-1, 2...
        ThreadFactory factory = Thread.ofPlatform().name("demo-worker-", 1).factory();

        ThreadPoolExecutor pool = new ThreadPoolExecutor(
                2, 4, 30L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(2),         // 有界候客区：最多排 2 人
                factory,
                new ThreadPoolExecutor.AbortPolicy() // 满载直接抛异常
        );

        for (int i = 1; i <= 7; i++) {
            final int id = i;
            try {
                pool.execute(() -> {
                    System.out.printf("任务%d -> [%s] (总线程=%d, 排队=%d)%n",
                            id, Thread.currentThread().getName(),
                            pool.getPoolSize(), pool.getQueue().size());
                    try { Thread.sleep(300); } // 模拟耗时，占住窗口不立刻释放
                    catch (InterruptedException e) { Thread.currentThread().interrupt(); }
                });
            } catch (RejectedExecutionException e) {
                System.out.printf("任务%d 被拒绝（窗口与队列全满）%n", id);
            }
        }
        pool.shutdown(); // 不再接新任务，等存量任务结束
        pool.awaitTermination(5, TimeUnit.SECONDS);
    }
}
```

实测可见：第 7 个任务精准被拒，且**任务 5、6 往往比先到的任务 3、4 更早执行**——因为 3、4 先坐进了候客区，5、6 触发开加班窗直接领走。这也印证了启用应急线程后不保证严格先进先出。

生产调参记住**“类型定起点，压测定终值”**：
- **CPU 密集型**（加解密、压缩、计算）：核心数从 `CPU 核数 + 1` 起步，避免无效切换。
- **I/O 密集型**（数据库、RPC、HTTP）：传统平台池从 `2 × CPU 核数` 起步按压测调优；**JDK 21/25** 高并发阻塞 I/O 优先换虚拟线程 + `Semaphore` 限流。
- **队列容量**：按“单秒吞吐 × 可容忍排队秒数”设定，宁可小队列快速降级，绝不设几十万。

第二段代码是一套可直接复用的**生产级有界线程池封装与优雅停机模板**：

```java
import java.util.concurrent.*;

public class OrderThreadPoolTemplate {
    // 生产规范：按业务独立建池，显式声明有界队列、命名线程工厂与告警拒绝策略
    public static ThreadPoolExecutor createPool(String bizName) {
        int cpu = Runtime.getRuntime().availableProcessors();
        int core = Math.max(2, cpu); // 核心线程：防止低配容器算出 1
        int max = core * 2;          // 应急上限：锁死线程数膨胀边界

        // JDK 21/25 线程工厂：规范命名便于排障，兜底捕获 execute() 未处理异常
        ThreadFactory factory = Thread.ofPlatform()
                .name(bizName + "-pool-", 1)
                .uncaughtExceptionHandler((t, e) ->
                        System.err.printf("[%s] 未捕获异常: %s%n", t.getName(), e.getMessage()))
                .factory();

        // 自定义拒绝策略：打告警日志后抛异常，便于监控联动与上游降级
        RejectedExecutionHandler alertHandler = (task, exec) -> {
            System.err.printf("[告警] %s 满载拒单！活跃=%d, 排队=%d%n",
                    bizName, exec.getActiveCount(), exec.getQueue().size());
            throw new RejectedExecutionException(bizName + " 线程池已满载");
        };

        return new ThreadPoolExecutor(core, max, 60L, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(200), factory, alertHandler);
    }

    // 优雅停机：在 JVM 钩子或 Spring @PreDestroy 调用，防强杀丢任务
    public static void shutdownGracefully(ExecutorService pool, long timeoutSec) {
        pool.shutdown(); // 拒接新单，继续跑完已接任务
        try {
            if (!pool.awaitTermination(timeoutSec, TimeUnit.SECONDS)) {
                pool.shutdownNow(); // 超时仍未结束则发中断信号强收
            }
        } catch (InterruptedException e) {
            pool.shutdownNow();
            Thread.currentThread().interrupt(); // 恢复当前线程中断标记
        }
    }
}
```

最后牢记两条线上保命经验：
1. **防 `submit()` 悄悄吞异常**：`execute()` 报错会进 `UncaughtExceptionHandler`，但 `submit()` 会把异常塞进 `Future`——不调 `future.get()` 异常就无声消失！务必在任务内 `try-catch` 打日志，或消费 `Future`。
2. **核心与慢任务隔离建池**：下单支付与报表导出绝不共用池子，防慢任务塞满队列拖垮核心链路。

---

## 小结与下篇预告

带走三条铁律，线程池配置彻底闭环：
1. **严禁无界**：生产禁调 `Executors` 传统工厂，必配**有界队列 + 业务命名线程工厂 + 告警拒绝策略**（JDK 21/25 纯高并发阻塞 I/O 可首选虚拟线程 + `Semaphore`）。
2. **牢记顺序**：任务流转走 **核心线程 → 阻塞队列 → 应急线程 → 拒绝策略**，队不满不扩容。
3. **守住底线**：不同业务隔离建池、`submit()` 防吞异常、停机走 `shutdown → awaitTermination` 优雅收尾。

> 👉 **下篇预告**：配好了稳健的自定义线程池，如何把商品详情页里的用户、库存、优惠券查询并行编排起来，把耗时从 900ms 压到 300ms？下一篇进入 **《Java 核心基石（七）：CompletableFuture 异步编排实战——接口聚合耗时从 900ms 压到 300ms》**，欢迎继续追更！
