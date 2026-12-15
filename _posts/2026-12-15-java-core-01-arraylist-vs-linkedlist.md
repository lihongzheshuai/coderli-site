---
layout: post
title: "Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透"
date: 2026-12-15 16:00 +0800
author: onecoder
comments: true
slug: java-core-01-arraylist-vs-linkedlist
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 1
tags: ["Java", "集合框架", "ArrayList", "LinkedList", "基础进阶"]
description: "背过「查询用 ArrayList、中间插删用 LinkedList」，实测却常反被吊打？本文从 1.5 倍扩容、System.arraycopy 与 CPU 缓存局部性讲透底层因果，并给出实战选型清单与可运行对比代码。"
---

学 Java 集合时，几乎人人都背过一句口诀：**读多写少用 `ArrayList`，中间频繁插删用 `LinkedList`**。

可到了真实业务里，这句口诀经常翻车。比如一个定时任务维护着 5 万条商品排序清单，中途要往列表中间插入几千条运营置顶项。开发同学特意把 `ArrayList` 换成“理论插入 `O(1)`”的 `LinkedList`，本以为性能会起飞，压测结果却浇了一盆冷水：**耗时不降反增，比 `ArrayList` 慢了好几倍，Young GC（年轻代垃圾回收）频率还飙升了一截！**

教科书明明没骗人，为什么线上代码跑起来却完全反着来？今天开启 **《Java 核心集合与并发基石系列》第 1 篇**，花 5 分钟从**内存连续性、CPU 缓存局部性、`System.arraycopy` 与 1.5 倍扩容**几条底层线索，把两者的选型真相一次讲透。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇（本文）**：Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透
> - **第 2 篇（预告）**：Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解
> - **第 3 篇（预告）**：Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战
> - **第 4 篇（预告）**：Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南

<!--more-->

## 一、先看底层“户型”：连续储物柜 vs 散落寻宝图

性能差异的根源，藏在它们在堆内存里的“住法”：

- **`ArrayList`（动态数组）**：底层是一整块**内存地址紧挨着的 `Object[]` 数组**，像超市里连续编号的储物柜。调 `get(i)` 时用 `首地址 + i × 格宽` 一步算到位置，时间复杂度是 **`O(1)`（大白话：存 10 条和存 100 万条，耗时几乎一样）**。
- **`LinkedList`（双向链表）**：每个元素都要单独包进一个 `Node` 对象，节点里存元素引用以及 `prev`、`next` 两个前后指针。这些 `Node` 散落在堆内存各处，靠指针像寻宝图一样串起来。

```text
// 堆内存排布直观对比（性能与 GC 差距的起点）
ArrayList  : [ref0 | ref1 | ref2 | ref3 | ref4 | 空 | 空]  ← 整块连续内存，CPU 顺着一路扫
LinkedList : [Node0] ──↗ ... [Node1] ──↘ ... [Node2]       ← 节点散落堆中，靠 prev/next 跳转寻址
```

顺手算一笔很现实的内存账。在 64 位 HotSpot JVM（默认开启 **CompressedOops 指针压缩**，把 8 字节引用压成 4 字节省内存）下：
- **`ArrayList`**：每格仅存 1 个引用，占 **4 字节**（算上扩容预留空槽，均摊约 4–6 字节）。
- **`LinkedList`**：每个元素多背一层 `Node` 外壳——12 字节对象头 + `item`、`next`、`prev` 三个 4 字节引用 = **24 字节**！

装 100 万个元素（不含业务对象本身），`ArrayList` 骨架只占 **4–6 MB**，`LinkedList` 光是 `Node` 壳子就吃掉 **24 MB**（整整 4–6 倍）。大量零散节点频繁创建与丢弃，正是开头压测里 Young GC 飙升的直接原因。

---

## 二、为什么连“中间插入”，`ArrayList` 也经常赢？

回到开头的困惑：往 5 万条数据的中间插元素，链表改指针是 `O(1)`，数组挪元素是 `O(n)`（耗时随数据量线性增长），凭什么实测常常是 `ArrayList` 反杀 `LinkedList`？关键在于两个被口诀漏算的真相。

### 1. 口诀漏算了“走到那个位置”的代价

链表改指针确实只动两三条引用（`O(1)`），前提是你**手里已经握着那个节点**！一旦调用 `linkedList.add(index, e)`，它必须先走 `node(index)` 找到目标节点。

看 OpenJDK `LinkedList.node(int index)` 源码就会发现：哪怕它做了折半方向优化（`index < (size >> 1)` 从表头往后走，否则从表尾往前走），往正中间插仍要一步步顺着指针走 **`n / 2` 步**，寻址本身就已经是 **`O(n)`**。还没动手插，`ArrayList` 已 `O(1)` 秒到现场，`LinkedList` 还在满堆找路。

### 2. CPU 缓存局部性与 `System.arraycopy` 的降维打击

你可能会问：`ArrayList` 定位完不也要把后面一半元素整体右移一格吗？大家都是 `O(n)`，凭什么数组挪位快得多？因果全在现代 CPU 与 JVM 的两重硬件红利里：

1. **CPU 缓存行（Cache Line）与空间局部性**：CPU 读内存不是按字节零买，而是每次把目标地址附近一整行 **64 字节**直接拉进超高速 L1 缓存。`ArrayList` 内存连续，拉一次就顺手带回相邻 **16 个元素引用**，硬件预取器还会提前把下一批拉进缓存；而 `LinkedList` 的节点散落堆中，每走一步 `x = x.next` 都极易触发 **Cache Miss（缓存未命中，CPU 停手去慢几十倍的主内存干等）**，也就是典型的“指针追逐”。
2. **`System.arraycopy` 是 JVM 固有方法（Intrinsic）**：`ArrayList` 移位不靠 Java 循环逐个搬，而是调 `System.arraycopy`。JVM 会把它直接替换成底层 C++ 的批量内存拷贝指令（利用 SIMD 向量指令整块平推），在连续内存里挪几万个 4 字节引用往往只需**微秒级**，把链表逐个跳指针按在地上摩擦。

---

## 三、`ArrayList` 真正的坑：1.5 倍扩容与根治法

`ArrayList` 这么强，难道完全没坑？不是——它唯一的日常性能暗坑叫**频繁扩容**。

看透现代 OpenJDK（JDK 17 / 21 / 25）`ArrayList.grow()` 的三步机制，就能一招根治：
1. **懒初始化**：`new ArrayList<>()` 刚建好时底层是长度为 `0` 的空数组，**直到第一次 `add()` 才正式分配默认容量 `10`**，避免空列表浪费内存。
2. **约 1.5 倍阶梯扩容**：容量满后按 `oldCapacity + (oldCapacity >> 1)` 计算新容量（右移 1 位即除以 2 取整），容量按 **`10 → 15 → 22 → 33 → 49 → …`** 增长，再经 `Arrays.copyOf`（底层仍是 `System.arraycopy`）整块拷贝进新数组，旧数组丢给 GC 回收。
3. **为何是 1.5 倍而非 2 倍？** 2 倍容易白白闲置近一半内存，1.5 倍在减少扩容次数与控制空间浪费之间折中更稳妥。

**闭环解法极简单**：如果已知大概要装 **10 万条**查库结果，随手写 `new ArrayList<>()` 会中途触发 **23 次扩容与大数组拷贝**（终值 `106,710`）；只要顺手改成 **`new ArrayList<>(100_000)`**，直接一步到位、**0 次扩容**！

---

## 四、两段代码走通验证 + 实战选型表

第一段代码示范日常开发最值钱的两个习惯：**预估容量建 `ArrayList`**，以及遇到队列、栈或首尾高频进出时，用 **`ArrayDeque`（循环数组双端队列，JDK 官方推荐替代 `LinkedList` 做队列与栈）** 避开节点碎片：

```java
import java.util.*;

public class ListBestPracticeDemo {
    public static void main(String[] args) {
        int expectedSize = 100_000;

        // ✅ 已知规模必传初始容量：一步到位，0 次扩容拷贝
        // 若用 new ArrayList<>()，从 10 涨到 106,710 会触发 23 次扩容
        List<Integer> orderIds = new ArrayList<>(expectedSize);
        for (int i = 0; i < expectedSize; i++) orderIds.add(i);

        // ✅ 队列/栈优先用 ArrayDeque：连续循环数组，无 24B Node 外壳
        Deque<String> queue = new ArrayDeque<>(64);
        queue.offerLast("task-1");      // 队尾入队，均摊 O(1)
        queue.offerLast("task-2");
        String next = queue.pollFirst(); // 队头出队，无需搬移元素，O(1)

        System.out.println("订单数=" + orderIds.size() + "，首任务=" + next);
    }
}
```

第二段代码可直接复制到本地 JDK 17+ 运行，直观验证**顺序遍历**、**中间插入**与**头部插入**的耗时差距：

```java
import java.util.*;

public class ListBenchmarkDemo {
    // 接收汇总结果，防止 JIT 编译器把无副作用循环优化掉
    private static volatile long blackhole;

    public static void main(String[] args) {
        int base = 50_000, inserts = 2_000;
        List<Integer> arr = new ArrayList<>(base + inserts);
        List<Integer> link = new LinkedList<>();
        for (int i = 0; i < base; i++) { arr.add(i); link.add(i); }

        // 1. 顺序遍历（用增强 for；LinkedList 调 get(i) 会退化成 O(n²)）
        long t1 = ms(() -> { long s = 0; for (int v : arr) s += v; blackhole = s; });
        long t2 = ms(() -> { long s = 0; for (int v : link) s += v; blackhole = s; });

        // 2. 正中间插入 2000 次（验证“中间插入用 LinkedList”误区）
        long t3 = ms(() -> { for (int i = 0; i < inserts; i++) arr.add(arr.size() / 2, i); });
        long t4 = ms(() -> { for (int i = 0; i < inserts; i++) link.add(link.size() / 2, i); });

        // 3. 纯头部插入 2000 次（LinkedList 免寻址才反超，实战建议 ArrayDeque）
        long t5 = ms(() -> { for (int i = 0; i < inserts; i++) arr.add(0, i); });
        long t6 = ms(() -> { for (int i = 0; i < inserts; i++) link.add(0, i); });

        System.out.printf("遍历(ms) ArrayList:%d vs LinkedList:%d%n", t1, t2);
        System.out.printf("中插(ms) ArrayList:%d vs LinkedList:%d%n", t3, t4);
        System.out.printf("头插(ms) ArrayList:%d vs LinkedList:%d%n", t5, t6);
    }

    // 纳秒计时器，统一换算为毫秒
    private static long ms(Runnable r) {
        long s = System.nanoTime(); r.run();
        return (System.nanoTime() - s) / 1_000_000;
    }
}
```

实跑结果会直接印证前面的推演：**顺序遍历与中间插入**中，`ArrayList` 凭借连续缓存与 `System.arraycopy` 往往大幅领先 `LinkedList`；只有**纯头部插入**时 `LinkedList` 才因免寻址反超（但该场景工程上更该用 `ArrayDeque`）。同时切记：**绝不对 `LinkedList` 写下标 `for` 循环调用 `get(i)`**，否则 `O(n²)` 寻址几万条就能把线程卡死。

把所有常见业务收束成一张选型表，开发时直接查：

| 业务场景 | 推荐集合 | 核心原因 |
| :--- | :--- | :--- |
| **95% 常规列表**（查询、遍历、尾插、偶尔中间增删） | **`ArrayList`**（已知规模传容量） | 内存连续省空间、吃满 CPU 缓存、`System.arraycopy` 搬运极快 |
| **队列（FIFO）、栈（LIFO）或首尾高频增删** | **`ArrayDeque`** | 循环数组无 `Node` 外壳、首尾均摊 `O(1)`，JDK 官方力荐 |
| **手握 `ListIterator` 原地删改，或队列需存 `null`** | **`LinkedList`** | 极少数免寻址窄场景（`ArrayDeque` 禁止存入 `null`） |
| **读远多于写的并发只读配置列表** | **`CopyOnWriteArrayList`** | 写时复制保并发安全、读完全无锁（本系列并发篇详解） |

---

## 小结与下篇预告

记住三条实战铁律，以后选 `List` 不再靠猜：
1. **打破“中间插入用 `LinkedList`”误区**：`add(index, e)` 先 `O(n)` 指针追逐找节点，反被 `ArrayList` 的 `O(1)` 定位、`System.arraycopy` 整块搬运与 CPU 缓存局部性反杀。
2. **建 `ArrayList` 顺手估容量**：默认懒分配 `10`、满后按 `1.5` 倍扩容；已知大概规模时直接 `new ArrayList<>(expectedSize)`，彻底省掉中间数组拷贝与 GC。
3. **写队列和栈别再用 `LinkedList`**：优先选 **`ArrayDeque`**，更省内存、更亲近 CPU 缓存。

> 👉 **下篇预告**：搞定了线性表 `List`，下一篇直击 Java 开发与面试的“头号常客”——**《Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解》**，一步步讲清哈希扰动、链表转红黑树为何定在阈值 `8`，以及 2 的幂次扩容的巧妙设计，欢迎继续追更！
