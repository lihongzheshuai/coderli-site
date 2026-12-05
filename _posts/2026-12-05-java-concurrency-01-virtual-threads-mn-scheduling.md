---
layout: post
title: "JDK 21/25 现代并发（一）：虚拟线程 M:N 调度原理与高并发 IO 适用边界"
date: 2026-12-05 10:00 +0800
author: onecoder
comments: true
slug: java-concurrency-01-virtual-threads-mn-scheduling
categories: ["Java技术研究", "JDK 21/25 现代并发系列"]
series: "JDK 21/25 现代并发系列"
series_order: 1
tags: ["Java", "JDK21", "虚拟线程", "并发编程", "JVM"]
description: "《JDK 21/25 现代并发系列》第 1 篇：用通俗大白话讲透传统平台线程 1:1 内核映射痛点、虚拟线程 Continuation 挂起恢复与 ForkJoinPool 载体线程 M:N 调度原理，以及 IO 密集型与 CPU 密集型边界和 Spring Boot 一行开启验证。"
---

做 Java 后端开发的同学，几乎都遇过一个让人纳闷的线上现象：大促或高峰期一来，接口延迟飙升、网关大片超时，打开监控一看——**服务器 CPU 利用率只有 15%，内存也还剩一大半！**

明明机器闲着，请求为什么堵死了？过去只能硬调线程池（容易打爆内存）或改写晦涩的异步回调代码。**虚拟线程（Virtual Threads）** 在 JDK 21 正式发布（JEP 444），并在当前主流长期支持版 **JDK 25 LTS** 中日趋完善，正是为了让你照常写直观的同步代码，就能轻松扛住高并发 IO。

为了让每篇都能在 **5–7 分钟内轻松读透**，我们在 **Java 现代服务端架构** 专栏开启 **《JDK 21/25 现代并发系列》（共 3 篇）**，循序展开：

> 📚 **《JDK 21/25 现代并发系列》连载目录**
> - **第 1 篇（本文）**：JDK 21/25 现代并发（一）：虚拟线程 M:N 调度原理与高并发 IO 适用边界
> - **第 2 篇（预告）**：JDK 21/25 现代并发（二）：虚拟线程 Pinning 排查、JDK 24 JEP 491 与 ScopedValue 改造
> - **第 3 篇（预告）**：JDK 21/25 现代并发（三）：CompletableFuture 共用池死锁根因与线程池三层隔离设计

作为第 1 篇，我们顺着完整因果线答透 **4 个问题**：**传统线程卡在哪？虚拟线程如何靠 M:N 调度破局？适用边界在哪里？Spring Boot 如何一行开启并验证？**

<!--more-->

## 一、先看痛点：为什么 CPU 很闲，接口却堵死了？

假设一个订单查询接口要依次查 MySQL、读 Redis、调风控 RPC。真正用 CPU 算业务的时间只有 **2 毫秒**，其余 **200 毫秒** 全在原地等网络回包——这就是 **阻塞 IO（线程发出网络或磁盘请求后干等结果返回）**。

问题出在传统 Java 线程的底层模型上。JDK 21 之前，`new Thread()` 建出来的都是 **平台线程（Platform Thread）**，与操作系统内核线程（OS Thread）是 **1:1 死绑定** 的，带来了两笔高昂成本：

- **内存贵**：每个平台线程创建时，操作系统通常要预留约 **1 MB** 固定栈空间（由 `-Xss` 控制，占堆外本地内存）。开 5,000 个线程光栈就要吃掉近 5 GB。
- **切换贵**：操作系统在数千线程间频繁轮换（**上下文切换**，需要在用户态和内核态间反复保存、恢复寄存器状态），CPU 光“换班”就耗掉不少算力。

正因为线程太“金贵”，Tomcat 默认最大工作线程数（`server.tomcat.threads.max`）只能设成 **200**。算一笔小学算术账：200 个线程每个被慢 IO 占住 200 毫秒（0.2 秒），系统吞吐上限（**QPS**，每秒请求数）就被死死锁在：

> **200 个线程 ÷ 0.2 秒/请求 = 1,000 QPS**

哪怕 8 核 CPU 几乎全在空转，第 201 个并发请求也只能排队干等——**200 个工人全站着等快递（网络回包），没人腾得出手接新活。**

---

## 二、核心机制：虚拟线程如何用 M:N 调度盘活空闲 CPU？

病因很清楚：等 IO 时不该白白占着操作系统线程。过去为了绕开这个瓶颈，不少团队被迫改写响应式或异步回调框架（如 WebFlux），但整套代码要改成链式回调，不仅可读性变差、排查报错堆栈头疼，老的 JDBC 数据库驱动也大多不兼容。

虚拟线程把“腾挪”逻辑直接做进了 JVM（Java 虚拟机）底层：它把 **海量业务任务（M 个虚拟线程）** 动态映射到 **少量操作系统线程（N 个载体线程）** 上，这就是 **M:N 调度模型**。业务代码照常写成最舒服的同步顺序逻辑，底层却能自动腾出空闲线程：

```text
  M 个虚拟线程（存在 Java 堆内存，轻量到可建数十万个）
  [虚拟线程 #1]   [虚拟线程 #2]   ...   [虚拟线程 #10000]
         └──────────────┬──────────────┘
                        ▼
  ┌───────────────────────────────────────────────────┐
  │  JVM 专用调度器：FIFO 模式 ForkJoinPool（工作窃取） │
  │  遇阻塞 IO → 存档栈帧到堆并卸载(Unmount)            │
  │  IO 就绪   → 重新入队并挂载(Mount)到空闲载体线程     │
  └─────────────────────┬─────────────────────────────┘
                        ▼
  N 个载体线程（Carrier Thread，真实 OS 线程，默认数 = CPU 核数）
       [载体线程 #1]       ...       [载体线程 #N]
```

拆开看，核心只有三个组件与一个关键动作：

1. **虚拟线程（Virtual Thread）**：JVM 自己管理的超轻量线程对象，初始仅占几百字节到几 KB 堆内存，栈空间按需伸缩，创建与销毁近乎零负担。
2. **载体线程（Carrier Thread）**：真正绑定 OS 内核、能上 CPU 跑指令的平台线程。虚拟线程必须“骑”在载体线程上才能执行代码。
3. **专用调度器（ForkJoinPool）**：JVM 为虚拟线程内置了独立的工作窃取线程池（闲置的载体线程会自动领取排队的虚拟线程执行）。它采用 **先进先出（FIFO）** 模式，默认并行度等于 CPU 核心数（可通过 `-Djdk.virtualThreadScheduler.parallelism` 调整，最大临时扩容上限 `maxPoolSize` 默认为 `max(并行度, 256)`），并与 `parallelStream` 的公共池完全隔离。

**那遇上阻塞 IO 时，载体线程是怎么瞬间脱身的？** 靠的是 **Continuation（续体，大白话就是“可随时存档、读档的执行进度条”）**：

- **挂载（Mount）**：调度器将虚拟线程 #1 放到载体线程 #1 上运行。
- **阻塞 → 卸载（Unmount）**：一旦执行到查库、HTTP 调用或 `Thread.sleep` 等阻塞操作，JVM 把当前调用栈和局部变量打包存进 Java 堆内存（称作 Stack Chunk 栈片段对象），随即将虚拟线程 #1 从载体线程上 **卸载**；载体线程 #1 立刻自由，马上切去执行虚拟线程 #2。
- **就绪 → 恢复（Resume）**：等底层网络回包到达，JVM 将虚拟线程 #1 放回调度队列，由任意空闲载体线程 **重新挂载**，从暂停的那一行无缝续跑。注意，恢复时完全可能换到另一条载体线程上运行，但对 Java 业务代码来说完全无感——`Thread.currentThread()` 拿到的始终是这条虚拟线程本身。

因果闭环至此打通：**业务代码依然保持最直观的同步阻塞写法，但底层 8 个 OS 载体线程就能轮流伺候上万个等 IO 的请求，彻底释放闲置 CPU。**

---

## 三、代码闭环验证：10,000 个阻塞 IO 任务对比

下面这段可在任意 JDK 21/25 直接运行的精炼程序，模拟 **10,000 个各自耗时 200 ms 的 IO 阻塞请求**，直观对比“200 线程平台池”与“虚拟线程”的执行差异：

```java
import java.time.Duration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;

public class VirtualThreadIoDemo {
    public static void main(String[] args) {
        int taskCount = 10_000; // 模拟 1 万个并发阻塞 IO 请求

        // 对照组：200 线程平台池（模拟默认 Tomcat 线程池上限）
        runDemo("平台线程池(200)", Executors.newFixedThreadPool(200), taskCount);

        // 实验组：JDK 21+ “每任务一虚拟线程”执行器（不池化，用完即弃）
        runDemo("虚拟线程执行器", Executors.newVirtualThreadPerTaskExecutor(), taskCount);
    }

    private static void runDemo(String name, ExecutorService pool, int count) {
        long start = System.currentTimeMillis();
        // JDK 19+ 起 ExecutorService 支持 try-with-resources，退出时自动等待任务全部结束
        try (pool) {
            IntStream.range(0, count).forEach(i -> pool.submit(() -> {
                try {
                    // 模拟 200ms 网络等待（在虚拟线程中会自动触发挂起卸载）
                    Thread.sleep(Duration.ofMillis(200));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt(); // 规范恢复中断标记
                }
            }));
        }
        System.out.printf("[%s] 完成 %d 个任务，总耗时：%d ms%n",
                name, count, System.currentTimeMillis() - start);
    }
}
```

对照执行机理，差距非常直白：
- **200 线程平台池**：每批只能同时等 200 个，10,000 个任务要分 50 批排队推进，`50 × 200 ms = 10,000 ms`，理论下限就在 **10 秒以上**。
- **虚拟线程执行器**：细心的读者会发现，`newVirtualThreadPerTaskExecutor()` 压根不需要传“线程数上限”参数。10,000 个虚拟线程几乎同时启动并在遇到 `sleep` 时瞬间卸载计时，200 ms 后一起唤醒收尾，整体耗时通常仅需 **几百毫秒**，且底层只占用了等于 CPU 核数的少量 OS 线程。

---

## 四、适用边界：虚拟线程不是银弹！

虚拟线程再好用，也切忌盲目全站替换。记住一条铁律：**它提升的是“等待 IO 时的并发吞吐”，既不会让单次计算跑得更快，也不会变出更多 CPU 核心。**

| 业务类型 | 典型场景 | 是否适用 | 核心原因 |
| :--- | :--- | :--- | :--- |
| **IO 密集型** | Web 聚合接口、查库、读 Redis、调 RPC 或大模型 API | **强烈适用** | 耗时多在等网，虚拟线程频繁卸载让出载体线程，吞吐成倍放大 |
| **CPU 密集型** | 视频转码、加解密、压缩打包、密集科学计算 | **不适用（略慢）** | 全程霸占 CPU 算个不停，无阻塞挂起点，反增调度与挂载开销 |

此外，上线前必须警惕 **瓶颈转移**：过去 Tomcat 200 线程像道天然水闸，开启虚拟线程后并发瞬间直通下游；如果数据库连接池（如 HikariCP 默认仅 10 条连接）或三方接口没做好限流，反而会把下游打垮。正确做法是用 **信号量（`Semaphore`，相当于限量通行证，专门限制同一时刻进入下游的并发数）** 按需保护稀缺资源，绝不要为了限流而把虚拟线程塞进线程池。

---

## 五、Spring Boot 一行开启实战与三点须知

从 **Spring Boot 3.2** 到最新的 **Spring Boot 3.5 / 4.x**（需 JDK 21+，生产强烈推荐 **JDK 25 LTS**，已包含 JDK 24 的 JEP 491 补齐早期 `synchronized` 钉住缺陷），只需在 `application.properties` 加入一行配置即可生效：

`spring.threads.virtual.enabled=true`（若是无 Web 容器的纯定时任务应用，需补加 `spring.main.keep-alive=true`，因为虚拟线程默认是 **守护线程（Daemon，只做后台辅助，若没有普通线程存活，JVM 会直接退出）**）。

配好后写一个极简接口，发一次请求即可闭环验证：

```java
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class VirtualThreadCheckController {

    @GetMapping("/demo/vt")
    public String checkThread() throws InterruptedException {
        // 模拟 100ms 下游 IO 等待，观察处理该请求的线程类型
        Thread.sleep(100);
        Thread t = Thread.currentThread();
        // 关闭开关：isVirtual=false | thread=Thread[...,http-nio-8080-exec-1,...]
        // 开启开关：isVirtual=true  | thread=VirtualThread[...,tomcat-handler-0]/runnable@ForkJoinPool-1-worker-1
        return "isVirtual=" + t.isVirtual() + " | thread=" + t;
    }
}
```

看到返回的 `isVirtual=true` 以及右侧挂载的 `@ForkJoinPool-1-worker-1`，就证明 M:N 调度已经接管请求。同时记牢三个变化：
1. **`server.tomcat.threads.max` 自动失效**：Tomcat 改为每请求新建一个虚拟线程，接入上限转移到 `server.tomcat.max-connections`（默认 8192）。
2. **`@Async` 与 `@Scheduled` 同步切换**：无需手写线程池，异步方法与定时任务一并切至虚拟线程执行器。
3. **禁止池化虚拟线程**：创建成本极低，坚持 **“一任务一虚拟线程、用完即弃”** 才是正确姿势。

---

## 小结与下篇预告

回看今天的完整因果闭环，记住四句话即可：
1. **卡在哪**：平台线程 1:1 绑死 OS 线程，内存重、数量少，慢 IO 堵死线程池导致 CPU 干闲着；
2. **怎么解**：虚拟线程靠 M:N 调度与 **Continuation** 在阻塞 IO 时存档卸载，让少量载体线程伺候上万请求；
3. **边界在哪**：专治高并发 IO 等待，不提速纯 CPU 计算，且要注意用 `Semaphore` 护住下游连接池；
4. **怎么落地**：Spring Boot 配置 `spring.threads.virtual.enabled=true` 一键接管，并用 `isVirtual()` 实测确认。

> 👉 **下篇预告（第 2 篇）**：一行开启虽然痛快，但如果你的系统还在跑 **JDK 21** 或引入了老版本驱动，一段看似无害的 `synchronized` 代码就能把虚拟线程死死“钉”在载体线程上（Pinning），让高并发吞吐瞬间打回原形！下周二 10:00，我们继续拆解 **《JDK 21/25 现代并发（二）：虚拟线程 Pinning 排查、JDK 24 JEP 491 与 ScopedValue 改造》**。
