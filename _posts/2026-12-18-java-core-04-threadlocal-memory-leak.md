---
layout: post
title: "Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南"
date: 2026-12-18 16:00 +0800
author: onecoder
comments: true
slug: java-core-04-threadlocal-memory-leak
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 4
tags: ["Java", "ThreadLocal", "内存泄漏", "并发编程"]
description: "用 ThreadLocal 透传登录用户和 TraceId，为何线程池下会串号又内存泄漏？本文讲清 ThreadLocalMap 弱引用链、remove() 铁律与 JDK 25 ScopedValue 现代解法。"
---

上一篇讲完 `ConcurrentHashMap`（多线程共享同一份数据）。日常开发还有一种相反需求：一次请求穿过 `Controller → Service → DAO` 七八层，每层都要读**当前登录用户**和 **`TraceId`（全链路追踪号）**。层层传参太丑，大家便请出 `ThreadLocal`（线程局部变量）。

可刚上线就接连翻车：先是客服报障**未登录游客看到了上一个 VIP 用户的账号（身份串号）**；紧接着监控告警，堆内存只涨不跌，最终触发 **OOM（OutOfMemoryError，内存溢出）**。

`ThreadLocal` 到底把数据存在哪？源码特意给 Key 用了弱引用，为何仍会内存泄漏？今天来到 **《Java 核心集合与并发基石系列》第 4 篇**，基于 **JDK 21 / JDK 25 LTS**，花 5 分钟讲清 **`ThreadLocalMap` 归属、弱引用链、`remove()` 铁律与 JDK 25 `ScopedValue`**。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇（本文）**：Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南
> - **第 5 篇（预告）**：Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清

<!--more-->

## 一、打破误区：数据其实没存在 `ThreadLocal` 里

很多人按字面以为，`ThreadLocal` 内部藏着一张全局 `Map<Thread, Object>`，拿当前线程当 Key 查值。但这样会踩中两个硬伤（**因**）：多线程读写同一张表要激烈抢锁，线程销毁后还得反向清理 Map，既慢又难管。

JDK 反过来设计了归属关系（**果**）：**数据存在每个 `Thread`（线程对象）自己的 `threadLocals` 字段里**（类型为 `ThreadLocalMap`）。打个比方，每个线程都背着专属**储物柜（`ThreadLocalMap`）**，`ThreadLocal` 变量只是一把**钥匙编号（Key）**；调用 `set()` 时，其实是取出当前线程，再用这把钥匙把值放进它自己的柜子。

```text
// Thread -> ThreadLocalMap -> Entry 引用链（实线=强引用，虚线=弱引用）
Thread（工作线程）
  └── 强引用 ──▶ threadLocals (ThreadLocalMap)
                    └── 强引用 ──▶ Entry[] table（开放地址法数组，冲突顺延找空位）
                                      └── Entry(WeakReference<ThreadLocal<?>> key, Object value)
                                            ├── 弱引用 - - -> ThreadLocal 实例（钥匙）
                                            └── 强引用 ──▶ RequestContext（用户 / TraceId）
```

这一反转让两件事顺理成章：
- **天生无锁隔离**：每个线程只翻自己的柜子，互不争抢，零锁开销。
- **数组更紧凑**：`ThreadLocalMap` 不挂链表，改用**开放地址法（线性探测：槽位被占就顺着数组往后找空位）**，适合单线程少量上下文存储。

---

## 二、因果拆解：为何 Key 用弱引用？为何仍会串号又泄漏？

### 1. 为什么 `Entry` 的 Key 要用弱引用？

先分清两种引用：**强引用**只要还连着，**GC（垃圾回收）** 绝不敢收；**弱引用（`WeakReference`）** 一旦没有外部强引用，下次 GC 立刻回收。

假设 Key 是强引用（**因**）：方法里新建的临时 `ThreadLocal` 用完后即使把外部变量置空，只要线程还活着，`Thread → Map → Entry → Key` 的强引用仍死死拽着它，Key 和 Value 永远无法释放。把 Key 改成 `WeakReference` 后（**果**），外部强引用一断，下次 GC 就能自动把 Key 收成 `null`，多了一道止损保险。

### 2. 用了弱引用，为何线程池里还会串号和 OOM？

根因不在弱引用，而在**线程池复用**——Tomcat、Netty 与 Spring Boot（如当前主流 Spring Boot 4.x）都会让核心线程**长期存活、反复接单**。一旦请求结束忘了调 `remove()`，两个灾难同时爆发：

1. **数据串号（最危险）**：实战中我们把 `ThreadLocal` 声明成 `private static final`（静态常量强引用一直在），**Key 根本不会变 `null`**！请求 A 塞进 `Alice` 没清理，同一线程接着处理未登录的游客请求 B（跳过鉴权未重写），下游 `get()` 直接读到 `Alice` 的身份与旧 `TraceId`。
2. **内存泄漏（温水煮青蛙）**：
   - 静态 `ThreadLocal`：200 个核心线程各自永久攥住最后一次请求的上下文（若塞了权限树或大列表，整片对象图被钉死在堆里）。
   - 非静态局部 `ThreadLocal`：GC 把弱引用 Key 清成 `null` 后，留下 `Entry(null, value)` 这种**陈旧条目（Stale Entry）**，而 `Thread → Map → Entry → Value` 仍是强引用！虽然 `set()`、`remove()` 和未命中的 `get()` 会顺带做**惰性清理**，但只要线程闲置不碰这张表，Value 就会一直卡在堆里直到 OOM。

一句点破：**弱引用不是罪魁祸首，“线程池复用 + 忘调 `remove()`”才是！**

---

## 三、两段代码走通验证：从 `try-finally` 到 JDK 25 `ScopedValue`

第一段代码用单线程线程池复现“游客串号读到 VIP”的事故，再演示标准 `try-finally` 清理闭环（Web 项目通常统一写在 `jakarta.servlet` 的 `OncePerRequestFilter` 中）：

```java
import java.util.concurrent.*;

public class ThreadLocalLeakDemo {
    // 不可变 record 封装轻量上下文（登录用户 + 链路追踪号）
    record RequestContext(String user, String traceId) {}

    // 推荐 private static final 声明，避免每次请求重复创建 Key
    private static final ThreadLocal<RequestContext> HOLDER = new ThreadLocal<>();

    public static void main(String[] args) throws Exception {
        // 模拟 Web 容器复用同一条工作线程处理连续请求
        try (ExecutorService pool = Executors.newSingleThreadExecutor()) {
            // ❌ 反例：请求 1（VIP）写入上下文后忘记 remove()
            pool.submit(() -> HOLDER.set(new RequestContext("Alice(VIP)", "trace-001"))).get();

            // 请求 2（未登录游客）复用同一线程，直接串号读到 Alice！
            pool.submit(() -> System.out.println("未清理串号 -> " + HOLDER.get())).get();

            // ✅ 正解：入口 set、finally 铁律 remove，异常分支也不留脏数据
            pool.submit(() -> {
                HOLDER.set(new RequestContext("Bob(VIP)", "trace-002"));
                try {
                    System.out.println("业务层读取用户 -> " + HOLDER.get().user());
                } finally {
                    HOLDER.remove(); // 彻底拔掉 Entry，同时释放 Key 与 Value
                }
            }).get();

            // 后续游客请求复用该线程，此时读到干净的 null
            pool.submit(() -> System.out.println("清理后游客 -> " + HOLDER.get())).get();
        }
    }
}
```

对比结果一目了然：未清理时游客直接拿到 `Alice(VIP) / trace-001`；加上 `finally` 里的 `HOLDER.remove()` 后，下个请求回到干净的 `null`，串号与泄漏一并根治。

但 `ThreadLocal` 始终靠人自觉写 `finally`，难免漏网；而且在 **JDK 21+ 虚拟线程（Virtual Threads）** 动辄数十万并发下，每条线程背一张可变 Map 开销偏高。为此，**JDK 25 LTS（JEP 506）正式转正了 `ScopedValue`（作用域值）**，从语言机制上根治痛点：

```java
public class ScopedValueModernDemo {
    // 轻量不可变上下文，配合 ScopedValue 实现安全透传
    record RequestContext(String user, String traceId) {}

    // JDK 25 LTS 正式特性（无需预览参数）：专为上下文透传与虚拟线程设计
    private static final ScopedValue<RequestContext> CTX = ScopedValue.newInstance();

    public static void main(String[] args) {
        // 仅在 run() 作用域内绑定，离开代码块（含抛异常）自动解绑，无需手写 remove()
        ScopedValue.where(CTX, new RequestContext("Alice(VIP)", "trace-2026"))
                .run(ScopedValueModernDemo::handleOrder);

        // 走出作用域自动失效，从源头杜绝线程池串号与内存泄漏
        System.out.println("作用域外是否仍绑定 -> " + CTX.isBound()); // 输出 false
    }

    private static void handleOrder() {
        // 下游任意层级只能安全读取，无法偷偷篡改上游绑定值
        RequestContext current = CTX.get();
        System.out.printf("安全透传 -> 用户=%s, TraceId=%s%n", current.user(), current.traceId());
    }
}
```

`ScopedValue` 靠**作用域结束自动释放**与**下游只读不可变**两条硬约束，彻底消灭“忘写 `remove()`”，配合虚拟线程与结构化并发还能零拷贝传给子任务。**JDK 25+ 新项目透传只读上下文首选 `ScopedValue`**；存量 JDK 17 / 21 项目或需可变状态时，坚守 `ThreadLocal + try-finally remove()`。

---

## 四、高频实战避坑速查表

| 实战场景 / 误区 | 底层卡点 | 正确实战姿势 |
| :--- | :--- | :--- |
| **透传用户、`TraceId`、日志 `MDC`（日志诊断上下文）** | 抛异常跳过末尾清理，导致复用线程串号或污染日志 | 在入口 `OncePerRequestFilter` 的 `try-finally` 统一 `remove()` 与 `MDC.clear()`；JDK 25+ 优先用 `ScopedValue` |
| **主线程开异步线程池丢上下文** | `ThreadLocal` 不跨线程；`InheritableThreadLocal` 仅在**新建线程**时拷贝，线程池复用照样串号 | 改用阿里 `TransmittableThreadLocal`（TTL）或 Micrometer Context Propagation 等任务装饰器自动透传并还原 |
| **往 `ThreadLocal` 塞大对象或列表** | 线程池核心线程长期持有最后一份大对象，抬高老年代占用 | 只存轻量不可变 `record`（如 `userId`、`tenantId`、`traceId`），严禁塞大缓存 |
| **虚拟线程里拿 `ThreadLocal` 缓存重对象** | JDK 21+ 虚拟线程数量极大且不池化，按线程缓存会瞬间撑爆堆 | 重对象改全局池化或无状态设计，只读上下文迁至 JDK 25 `ScopedValue` |

---

## 小结与下篇预告

记住三条实战铁律，`ThreadLocal` 原理与避坑就能彻底闭环：
1. **看透存储归属**：数据存在每个 `Thread` 自己的 `ThreadLocalMap` 中，`ThreadLocal` 只是钥匙，天然无锁隔离。
2. **守住 `remove()` 底线**：Key 用弱引用只是止损保险；真正引发串号与泄漏的是**线程池复用 + 忘调 `remove()`**，必须把清理写死在 `finally` 里。
3. **跟进现代演进**：跨线程池异步传递别盲信 `InheritableThreadLocal`；**JDK 25 LTS** 及以上新项目做只读上下文透传，首选自动解绑的 **`ScopedValue`**。

> 👉 **下篇预告**：不想共享数据时靠 `ThreadLocal` 隔离；可多个线程**必须争抢同一份共享资源**时，就绕不开锁与可见性。下一篇进入 **《Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清》**，把 Java 并发最核心的两大关键字讲透，欢迎继续追更！
