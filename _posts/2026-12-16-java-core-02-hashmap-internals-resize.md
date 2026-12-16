---
layout: post
title: "Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解"
date: 2026-12-16 16:00 +0800
author: onecoder
comments: true
slug: java-core-02-hashmap-internals-resize
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 2
tags: ["Java", "HashMap", "集合框架", "数据结构", "基础进阶"]
description: "按 1000 条数据写了 new HashMap<>(1000)，为何插到第 769 条仍触发扩容？本文图解 HashMap 数组、链表与红黑树演进，讲透扰动函数、0.75 负载因子与容量估算。"
---

上一篇讲完 `ArrayList` 预估容量能省掉 23 次扩容，有位同事举一反三：批处理任务已知要缓存 **1,000** 条商品数据，顺手写下 `new HashMap<>(1000)`，以为 1,000 个槽装 1,000 条数据肯定 0 次扩容。

结果监控一拉，**插到第 769 条数据时，`HashMap` 还是触发了扩容和全量搬迁**。另一边，还有人把可变业务对象当 Key 塞进 Map，改了个字段再 `get()`，明明数据就在里面，返回值却变成了 `null`。

这两个高频踩坑，都藏在 `HashMap` 的底层设计里。今天来到 **《Java 核心集合与并发基石系列》第 2 篇**，花 5 分钟顺着因果线索（基于 JDK 8+ 及 JDK 17 / 21 LTS 源码），把**底层结构、扰动函数、树化阈值 8、负载因子 0.75 与 2 的幂次扩容**一次讲透。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇（本文）**：Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解
> - **第 3 篇（预告）**：Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战
> - **第 4 篇（预告）**：Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南

<!--more-->

## 一、底层骨架：数组打头阵，链表与红黑树兜底

`HashMap` 查询平均只要 **`O(1)`（大白话：不管存 10 条还是 100 万条，耗时几乎不变）**，靠的是底层一块连续数组 `Node<K,V>[] table`，数组的每一格叫一个**哈希桶（Bucket）**。

存数据时，根据 Key 算出数组下标，像按门牌号开快递柜一样一步直达。但格子有限，两个不同的 Key 难免算出同一个下标——这就是**哈希冲突（Hash Collision）**。JDK 8+ 的解法是**数组 + 单向链表 + 红黑树**：

```text
// JDK 8+ HashMap 底层结构（table 默认长度 16）
table[0] -> null
table[1] -> [K1,V1] -> [K2,V2] -> [K3,V3]   // 少量冲突：尾插法挂成单向链表，查询 O(n)
table[2] -> [K4,V4]                         // 无冲突：单节点一步直达，查询 O(1)
table[7] -> 红黑树（链表超 8 且数组 >= 64）    // 极端冲突兜底：自平衡查找，查询压回 O(log n)
```

平时桶里只有 1 个节点直接命中；偶尔碰撞就用**尾插法**挂在链表尾部；极端冲突下链表拉得太长，为避免查询退化成从头扫到尾的 `O(n)`，再升级成**红黑树（自动保持左右大致平衡的二叉查找树）**，把查找耗时稳在 **`O(log n)`（哪怕桶里挤进 1,000 个元素，最多比对 10 次左右）**。

---

## 二、为什么容量必为 2 的幂？扰动函数在忙什么？

给 Key 分配桶下标，最直觉的是取余 `hash % n`，但 CPU 做除法取余偏慢。`HashMap` 利用了一条巧妙的位运算规律：**只要数组长度 `n` 是 2 的幂（16、32、64…），`n - 1` 的二进制低位就全是 `1`**（如 `16 - 1 = 15`，二进制低 4 位是 `1111`）。此时 `hash % n` 等价于极快的**位与运算 `(n - 1) & hash`（两位同为 1 才得 1）**。

因此无论你在构造方法里传多少，内部 `tableSizeFor()` 都会向上取整到最近的 2 的幂——比如传 `1000`，实际容量会变成 **`1024`**。

可位与运算随即引出一个新痛点（**因**）：`n = 16` 时 `(n - 1) & hash` **只看 `hashCode()` 的最低 4 位，高 28 位完全浪费**。如果一批 Key 仅高位不同、低 4 位凑巧一样，就会扎堆撞进同一个桶。

根治办法就是 `HashMap.hash()` 里的**扰动函数**（**果**）：`(h = key.hashCode()) ^ (h >>> 16)`。大白话讲，就是**把高 16 位右移下来，与低 16 位做异或（`^`，相同为 0、不同为 1）**，把高位特征“揉”进低位。只多花 1 次右移和 1 次异或，就大幅压低了哈希碰撞概率。

---

## 三、红黑树为什么定在阈值 8，还要等数组满 64？

既然红黑树更快，为何不一开始就用？因为**树节点 `TreeNode` 占用的内存大约是普通 `Node` 的 2 倍**，增删还得左旋、右旋维护平衡；桶里只有两三个节点时，链表反而更轻更快。

OpenJDK 作者在源码注释里用**泊松分布（估算随机事件落入同桶次数的概率模型）**算过账：在 `0.75` 负载因子和均匀哈希下，单桶节点数达到 `0 / 1 / 2` 的概率合计超过 `98.5%`，而撞到 **8 个节点**的概率仅 **`0.00000006`（不到千万分之一）**。所以正常业务极少树化；一旦桶里已有 8 个节点、**插入第 9 个时**（源码条件 `binCount >= TREEIFY_THRESHOLD - 1`，`TREEIFY_THRESHOLD = 8`），往往是 `hashCode()` 写坏或遭遇哈希碰撞攻击，此时树化才值回票价。

进入 `treeifyBin()` 后还有第二道阀门——**`MIN_TREEIFY_CAPACITY = 64`**：
- **数组长度 `< 64`**：优先**扩容（`resize`）**而非建树，表太小导致的拥挤扩宽一倍就能打散，成本更低；
- **链表超 8（第 9 个入桶）且数组 `>= 64`**：才真正转为红黑树；
- **退化阈值 `UNTREEIFY_THRESHOLD = 6`**：拆分或删除后树节点降到 `6` 个及以下才退回链表。在 6 和 8 之间留出缓冲带，避免节点数在 7、8 之间震荡时反复树化与退化。

---

## 四、负载因子 0.75 与 2 倍扩容：解开“第 769 条扩容”之谜

回到开头的现象：为何 `new HashMap<>(1000)` 刚插到第 **769** 条就扩容？关键在**负载因子（Load Factor，默认 `0.75f`）**，它决定了扩容门槛 **`threshold = capacity × 0.75`**——定太低（如 `0.5`）浪费一半内存，定太高（如 `1.0`）冲突激增，`0.75` 是空间与冲突率的经典平衡点。

套入公式，因果立刻闭环：
1. `new HashMap<>(1000)` 经 `tableSizeFor(1000)` 取 2 的幂，得到容量 **`1024`**（同样是**懒初始化**，首次 `put()` 才分配数组）；
2. 扩容阈值 `threshold = 1024 × 0.75 = 768`；
3. 插入第 **769** 条数据时突破阈值，立即触发 `resize()` 翻倍扩到 **`2048`**！

而且 2 的幂在扩容搬家时非常聪明：容量翻倍后，新掩码只比旧掩码多看 **1 个高位比特**。JDK 8+ 无需重算哈希，直接用 `(e.hash & oldCap) == 0` 就能把原桶链表原地拆成两段——为 `0` 留在**原下标 `i`**，非 `0` 挪到 **`i + oldCap`**，全程尾插保持顺序，顺带终结了 JDK 7 头插法并发成环的旧坑。

想装 `1,000` 条且 **0 次扩容**，正确姿势有两种：
- **JDK 8–17**：传 `(int) Math.ceil(expectedSize / 0.75d)`（或 `(int) (expectedSize / 0.75f) + 1`），`1334` 向上取整为 `2048`，阈值 `1536`；
- **JDK 19+ / JDK 21 LTS（推荐）**：直接调官方工厂方法 **`HashMap.newHashMap(1000)`**（同类还有 `HashSet.newHashSet`、`LinkedHashMap.newLinkedHashMap`），底层自动按 `Math.ceil(n / 0.75d)` 算容量，彻底告别手算。

---

## 五、两段代码走通验证 + 日常避坑表

第一段代码演示**容量估算避坑**与**扰动 + 位与落桶计算**，直观验证 `1024 → 768` 与 `HashMap.newHashMap` 的差异：

```java
import java.util.*;

public class HashMapCapacityDemo {
    public static void main(String[] args) {
        int expectedSize = 1000;

        // ❌ 误区：传 1000 -> 取整为 1024 -> 阈值 768，插到第 769 条仍触发扩容
        Map<Integer, String> naiveMap = new HashMap<>(expectedSize);

        // ✅ JDK 8~17 通用写法：1000 / 0.75 向上取整为 1334 -> 底层 2048（阈值 1536）
        int initCap = (int) Math.ceil(expectedSize / 0.75d);
        Map<Integer, String> jdk17Map = new HashMap<>(initCap);

        // ✅ JDK 19+ / 21 LTS 推荐写法：官方工厂方法自动算容量，0 次扩容
        Map<Integer, String> modernMap = HashMap.newHashMap(expectedSize);
        for (int i = 0; i < expectedSize; i++) {
            naiveMap.put(i, "v" + i);
            jdk17Map.put(i, "v" + i);
            modernMap.put(i, "v" + i);
        }

        // 手算一次 JDK 8+ 扰动与落桶：高 16 位异或低 16 位，再与 (n - 1) 位与
        int n = 16;
        String key = "order-2026";
        int h = key.hashCode();
        int bucket = (n - 1) & (h ^ (h >>> 16)); // 等价于取模，结果落在 0~15
        System.out.printf("已装 %d 条，Key[%s] 落入 %d 号桶%n", modernMap.size(), key, bucket);
    }
}
```

第二段代码复现开头第二个真实坑——**可变对象当 Key 导致查丢数据与内存泄漏**，并给出 JDK 17+ 不可变 `record` 的根治写法：

```java
import java.util.*;

public class HashMapKeyPitfallDemo {
    // 反例：可变 Key，put 后若修改参与 hashCode 的字段，新旧桶下标就会对不上
    static class MutableKey {
        String code;
        MutableKey(String code) { this.code = code; }
        @Override public int hashCode() { return Objects.hash(code); }
        @Override public boolean equals(Object o) {
            return o instanceof MutableKey other && Objects.equals(code, other.code);
        }
    }

    // 正例：JDK 17+ 不可变 record，自动生成一致的 equals/hashCode 且禁止篡改
    record OrderKey(long tenantId, String orderNo) {}

    public static void main(String[] args) {
        // 1. 复现数据“消失”：改字段后 hashCode 变了，节点却还滞留在旧桶里无法回收
        Map<MutableKey, String> badMap = HashMap.newHashMap(4);
        MutableKey k = new MutableKey("A001");
        badMap.put(k, "VIP订单");
        k.code = "A002"; // 篡改参与哈希的字段
        System.out.println("篡改可变 Key 后查询：" + badMap.get(k)); // 输出 null

        // 2. 正解：优先用 String、Long 或不可变 record 作 Key
        Map<OrderKey, String> safeMap = HashMap.newHashMap(4);
        safeMap.put(new OrderKey(101L, "ORD-99"), "已支付");
        System.out.println("不可变 record 查询：" + safeMap.get(new OrderKey(101L, "ORD-99")));
    }
}
```

把高频实战要点收束成一张速查表：

| 维度 | 推荐做法 / 核心机制 | 避坑提醒 |
| :--- | :--- | :--- |
| **初始容量** | JDK 19+ 用 `HashMap.newHashMap(n)`；旧版传 `(int) Math.ceil(n / 0.75d)` | 别写 `new HashMap<>(1000)` 以为装 1000 条不扩容 |
| **自定义 Key** | 优先选 `String`、`Long` 或不可变 `record` | 必成对重写 `equals` 与 `hashCode`，严禁 `put` 后改 Key |
| **树化条件** | 单桶超 8（第 9 个入桶）且数组长度 `>= 64` | 线上若见大量 `TreeNode`，先查自定义 Key 的哈希碰撞 |
| **并发安全** | 仅限单线程或方法局部变量 | 多线程读写必须换 `ConcurrentHashMap` |

---

## 小结与下篇预告

记住三条实战规律，`HashMap` 底层与排坑就能一通百通：
1. **快且稳的根源**：`2` 的幂容量配合 `(n - 1) & hash` 与高 16 位扰动打散冲突；极端场景在**单桶超 8 且数组 `>= 64`** 时升级红黑树保底 `O(log n)`。
2. **省掉多余扩容**：默认负载因子 `0.75` 让阈值等于 `capacity × 0.75`；已知规模时直接上 **`HashMap.newHashMap(expectedSize)`**（旧版除以 `0.75` 向上取整）。
3. **防止数据“查丢”**：`HashMap` 先凭 `hashCode()` 找桶、再凭 `equals()` 核对 Key，自定义 Key 务必**成对重写且不可变**。

> 👉 **下篇预告**：JDK 8 已经用尾插法修掉了扩容死循环，为什么多线程下依然严禁直接用 `HashMap`？下一篇走进并发实战——**《Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战》**，带你从并发写覆盖现场一路看清 `CAS + synchronized` 桶级锁的演进思路，欢迎继续追更！
