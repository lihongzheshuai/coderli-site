---
layout: post
title: "Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战"
date: 2026-12-17 16:00 +0800
author: onecoder
comments: true
slug: java-core-03-concurrenthashmap-safety
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 3
tags: ["Java", "ConcurrentHashMap", "并发编程", "集合框架"]
description: "JDK 8 修掉了 HashMap 扩容死循环，为何多线程用它仍会丢数据？本文讲清并发写覆盖与扩容丢值真相、ConcurrentHashMap 桶锁演进，以及 computeIfAbsent 原子操作与三大高频误用坑。"
---

上一篇讲到，JDK 8 把 `HashMap` 扩容改成尾插法，顺手终结了 JDK 7 时代臭名昭著的“链表成环、CPU 飙到 100%”事故。不少同学于是误以为：“既然不死循环了，多线程拿它做个本地缓存或接口计数器，应该问题不大吧？”

结果压测一跑就翻车：8 个线程往同一个 `HashMap` 各塞 1,000 条不同 Key 的记录，总共 8,000 条，跑完一看 `size()` 常常只剩 7,400 多条，**几百条数据无声蒸发**。更离谱的是，有人换上 `ConcurrentHashMap`，按习惯写下 `get → 加一 → put`，统计值**还是少了一截**！

为什么 `HashMap` 并发写一定会丢数据？`ConcurrentHashMap` 凭什么既安全又高并发？换了它为何还会算错？今天来到 **《Java 核心集合与并发基石系列》第 3 篇**，花 5 分钟按因果脉络，把 **`HashMap` 并发翻车真相、桶锁演进、`CAS + synchronized` 原理及 `computeIfAbsent` 避坑** 一次讲透。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇（本文）**：Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战
> - **第 4 篇（预告）**：Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南

<!--more-->

## 一、为什么 JDK 8+ 多线程仍绝对不能用 `HashMap`？

`HashMap` 为追求单线程极致性能，内部没有任何同步控制。多线程并发读写时，即便不死循环，也会触发三类致命问题：

1. **写入覆盖（数据静默丢失）**：线程 A、B 同时算到同一个空桶，双双判断“桶为空”并先后写入，后写线程直接覆盖前一个节点，毫无报错提示。
2. **并发扩容丢值与读 `null`**：两个线程同时触发 `resize()` 时会各自新建 2 倍数组并覆盖底层 `table` 引用，后覆盖的新数组把先搬完的数据整批丢弃；读线程在搬迁途中查询，也可能明明存过却读到 `null`。
3. **计数失准与遍历抛异常**：`++size` 不是**原子操作（不可打断的最小步骤）**，拆成“读、加 1、写”三步，并发必然少算；一线程遍历时另一线程增删，还会立刻抛出 `ConcurrentModificationException`（并发修改异常）。

结论很干脆：**`HashMap` 只允许用在单线程或方法内部局部变量，跨线程共享读写严禁裸用**。

---

## 二、安全方案演进：从“整张表上锁”到“只锁一个桶”

裸用会乱套，加锁就能解决安全问题（**因**），但**锁粒度（锁住多大一片地盘）**决定了高并发会不会堵死：

1. **全表大锁：`Hashtable` / `Collections.synchronizedMap`**
   所有读写方法共用同一把 `synchronized`（同步锁，同一时刻仅许一个线程进门）。哪怕线程 A 改 1 号桶、线程 B 查 9 号桶，互不相干也得排队，并发一高吞吐量暴跌。
2. **JDK 7 分段锁：`Segment` 数组**
   把整张表拆成默认 **16 个分段（`Segment`）**，每段配一把 `ReentrantLock`（可重入锁），不同分段可并行写。但并发上限锁死在 16，扩容也不会增加锁数量，查询还得定位两次。
3. **JDK 8+ 桶级锁：`CAS` + 桶头节点 `synchronized`**
   彻底砍掉 `Segment`，回归 `Node[]` 数组 + 链表 + 红黑树，把锁精细到**单个哈希桶**（**果**）——16 个桶有 16 把锁，扩到 1,024 个桶就自动拥有 1,024 把锁！

```text
// 三代并发 Map 锁粒度对比（锁切得越细，并发冲突越少）
全表锁 (Hashtable)        : [==== 整张 table 共用 1 把锁，所有线程排队 ====]
JDK 7  分段锁 (Segment)   : [Seg0🔒] [Seg1🔒] ... [Seg15🔒]   // 并发度受限于分段数
JDK 8+ 桶锁 (Node 头节点) : [桶0] [桶1🔒] [桶2] [桶3🔒] ...   // 空桶无锁 CAS，冲突仅锁单桶头节点
```

---

## 三、核心拆解：`CAS` + `synchronized` 怎么做到又快又稳？

理解 JDK 8+（含 JDK 17 / 21 LTS）的 `ConcurrentHashMap`，抓住两件核心武器即可：

- **`CAS`（Compare-And-Swap，比较并交换）**：大白话叫“无锁乐观试探”——写入前核对当前值是否等于期望旧值（如期望空桶为 `null`），一致就由 CPU 硬件指令一步原子替换；若已被别人抢先修改，就不覆盖并重试。全程不挂起线程，开销极低。
- **桶头 `synchronized`**：现代 JVM 已对 `synchronized` 做了**锁升级优化**（低竞争走轻量级锁，第 5 篇细讲），而且直接锁在已有头节点上，无需像 `ReentrantLock` 为每个桶额外创建锁对象，大幅省内存。

放进一次 `put(key, value)`，四步完成闭环：
1. **拦截 `null`**：Key 或 Value 为 `null` 直接抛 `NullPointerException`。
2. **空桶走 `CAS` 无锁插队**：定位到空桶时直接 `CAS` 放入新节点，**零加锁**。
3. **遇扩容顺手帮忙搬家**：若桶头是 **`ForwardingNode`（转移标记节点）**，说明表正在扩容，当前线程不会干等，而是主动领一段旧桶一起搬迁（**多线程协助扩容**），把扩容耗时均摊给多个线程。
4. **哈希冲突再锁桶头**：只有桶非空时，才用 `synchronized (head)` 仅锁住当前桶第一个节点，完成尾插或红黑树更新——其他桶照常并发读写。

顺带解开两个高频追问：
- **为何 `get()` 全程无锁？** `Node` 的 `val`、`next` 与数组 `table` 均用 **`volatile`（内存可见性：改完立刻刷回主存，其他线程马上读到最新值）** 修饰，高并发读几乎跑平普通 `HashMap`。
- **为何禁止 `null` 键值？** 避免并发**二义性**——`get(k)` 返回 `null` 时，分不清是“Key 不存在”还是“Value 本身就是 `null`”。多线程下补调 `containsKey(k)` 期间数据可能已被修改，干脆源头禁止。

---

## 四、两段代码走通验证 + 三大高频误用避坑

解开开头第二个悬案：**`ConcurrentHashMap` 只保证“单个方法”线程安全，不保证你把多个方法拼起来的“复合操作”安全**！线程 A、B 同时 `get()` 到 `10`，各自加 1 后 `put(11)`，还是丢计数。

第一段代码对比 **`get + put` 误用**、**`merge` 原子累加** 与 **`computeIfAbsent + LongAdder`**（JDK 官方推荐的高频热点计数写法）：

```java
import java.util.Map;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;

public class ConcurrentMapAtomicDemo {
    public static void main(String[] args) throws InterruptedException {
        Map<String, Long> unsafe = new ConcurrentHashMap<>();
        ConcurrentHashMap<String, Long> merged = new ConcurrentHashMap<>();
        ConcurrentHashMap<String, LongAdder> adders = new ConcurrentHashMap<>();

        int threads = 8, perThread = 10_000;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch latch = new CountDownLatch(threads);

        for (int t = 0; t < threads; t++) {
            pool.submit(() -> {
                try {
                    for (int i = 0; i < perThread; i++) {
                        // ❌ 误用：单次 get/put 安全，拼成两步就非原子，并发必丢计数
                        Long old = unsafe.get("pay_api");
                        unsafe.put("pay_api", old == null ? 1L : old + 1);

                        // ✅ 写法一：merge 把「读+加+写」收进桶锁内一步原子完成
                        merged.merge("pay_api", 1L, Long::sum);

                        // ✅ 写法二（热点 Key 首选）：LongAdder 分槽累加，大幅压低竞争
                        adders.computeIfAbsent("pay_api", k -> new LongAdder()).increment();
                    }
                } finally {
                    latch.countDown(); // 当前线程任务结束，门闩计数减 1
                }
            });
        }
        latch.await(); // 等待 8 个线程全部跑完
        pool.shutdown();

        System.out.printf("期望=%d | get+put=%d | merge=%d | LongAdder=%d%n",
                threads * perThread, unsafe.get("pay_api"),
                merged.get("pay_api"), adders.get("pay_api").sum());
    }
}
```

第二段代码复现另外两个高频暗坑——**`putIfAbsent` 急切求值**与 **`computeIfAbsent` 递归更新异常**：

```java
import java.util.concurrent.ConcurrentHashMap;

public class ComputeIfAbsentPitfallDemo {
    // 模拟开销较大的初始化方法（如解析配置、构建规则引擎）
    private static String buildConfig(String tenant) {
        System.out.println("触发重对象初始化 -> " + tenant);
        return "CFG-" + tenant;
    }

    public static void main(String[] args) {
        ConcurrentHashMap<String, String> cache = new ConcurrentHashMap<>();
        cache.put("t1", "CFG-t1-cached");

        // ❌ 坑一：putIfAbsent 先算出参数再传值，Key 已存在也会白白构造一次对象
        cache.putIfAbsent("t1", buildConfig("t1"));

        // ✅ 正解：computeIfAbsent 仅在 Key 缺失时执行 Lambda，真正懒加载且原子执行
        String cfg = cache.computeIfAbsent("t1", ComputeIfAbsentPitfallDemo::buildConfig);
        System.out.println("命中缓存：" + cfg);

        // ❌ 坑二：在 computeIfAbsent 回调内修改同一张 Map
        // 默认容量 16 下 "@" 与 "P" 落入同一 0 号桶：JDK 8 死循环，JDK 9+ 抛异常
        try {
            cache.computeIfAbsent("@", k1 -> cache.computeIfAbsent("P", k2 -> "nested"));
        } catch (IllegalStateException ex) {
            System.out.println("捕获递归更新异常：" + ex.getMessage());
        }
    }
}
```

把高频实战要点收束成一张速查表：

| 场景 / 误区 | 底层卡点 | 正确实战姿势 |
| :--- | :--- | :--- |
| **先查后写（计数、更新）** | `get` 与 `put` 分两步，中间易被其他线程插队 | 改用 `merge`、`compute`、`replace`；热点计数配 `LongAdder` |
| **缓存懒加载重对象** | `putIfAbsent(k, newObj())` 先急切创建对象再判重 | 改用 `computeIfAbsent(k, k -> create())` |
| **回调内慢 I/O 或递归写本 Map** | `computeIfAbsent` 期间锁住当前桶（占位节点 `ReservationNode`），拖垮同桶并发；递归写同桶 JDK 8 死循环、JDK 9+ 抛 `IllegalStateException` | 回调保持轻量纯计算，严禁慢查库或再改同一张 Map |
| **并发读 `size()` 与遍历** | 底层借鉴 `LongAdder` 用分散 `CounterCell` 计数，`size()` 是瞬时近似值；迭代器**弱一致性**（不抛并发修改异常，但未必立即可见新写入） | 超大集合用 `mappingCount()`（返回 `long` 防溢出）；勿把 `size()` 当强锁条件 |

---

## 小结与下篇预告

记住三条实战红线，`ConcurrentHashMap` 就能稳稳落地：
1. **守住线程边界**：`HashMap` 绝不跨线程共享；并发读写用 `ConcurrentHashMap`，靠 **`CAS` 空桶无锁写 + 桶头 `synchronized` + `volatile` 无锁读** 兼顾安全与吞吐。
2. **杜绝拆步复合操作**：只保单方法原子性；累加用 `merge` 或 `computeIfAbsent + LongAdder`，懒加载用 `computeIfAbsent` 替代 `putIfAbsent`。
3. **敬畏回调与 `null` 约束**：`computeIfAbsent` 回调严禁慢 I/O 与递归改本表，也别往里塞 `null` 键或 `null` 值。

> 👉 **下篇预告**：`ConcurrentHashMap` 解决的是“多线程共享同一份数据怎么安全读写”；若反过来，每个请求线程只想安全保管一份**互不干扰的专属上下文**（如当前登录用户、`TraceId`），该靠谁？下一篇进入 **《Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南》**，从线上串号与 OOM 事故讲透 `ThreadLocalMap` 与 `remove()` 闭环，欢迎继续追更！
