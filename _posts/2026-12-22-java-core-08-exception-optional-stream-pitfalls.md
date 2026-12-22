---
layout: post
title: "Java 核心基石（八）：Java 异常处理、Optional 与 Stream 流实战中的 7 个高频踩坑"
date: 2026-12-22 16:00 +0800
author: onecoder
comments: true
slug: java-core-08-exception-optional-stream-pitfalls
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 8
tags: ["Java", "Stream", "Optional", "代码规范"]
description: "日常写 Java 业务代码，吞掉异常堆栈、orElse 提前查库、Collectors.toMap 遇 null 报 NPE、parallelStream 拖垮公共池是最常见的暗坑。本文基于 JDK 21/25 LTS 逐一拆解 7 个高频踩坑原因与标准改法。"
---

前几篇聊完了集合与并发，今天回到每天写得最多的业务代码：**异常处理、`Optional` 判空与 `Stream` 流**。

很多线上故障都藏在看似优雅的几行常规代码里：报警日志只有一句 `操作失败: null` 找不到行号；命中缓存却仍在疯狂查库；本地跑通的 `toMap` 一上生产就因脏数据崩溃。本文基于 **JDK 21 / JDK 25 LTS**（2026 年最新长期支持版），按 **“翻车现象（因）→ 底层卡点 → 标准改法（果）→ 代码闭环”** 一次扫清这 **7 个高频暗坑**。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇**：[Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南](/java-core-04-threadlocal-memory-leak/)
> - **第 5 篇**：[Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清](/java-core-05-synchronized-and-volatile/)
> - **第 6 篇**：[Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板](/java-core-06-threadpoolexecutor-guide/)
> - **第 7 篇**：[Java 核心基石（七）：CompletableFuture 异步编排实战——接口聚合耗时从 900ms 压到 300ms](/java-core-07-completablefuture-orchestration/)
> - **第 8 篇（本文）**：Java 核心基石（八）：Java 异常处理、Optional 与 Stream 流实战中的 7 个高频踩坑
> - **第 9 篇（预告）**：Java 核心基石（九）：通俗看懂 JVM 运行时内存结构与 4 种常见 OOM 排查思路
> - **第 10 篇（预告）**：Java 核心基石（十）：大对象、字符串拼接与序列化——Java 业务代码立竿见影的性能优化清单

<!--more-->

## 一、异常处理：别抹平案发现场，别拿异常当 `if`

### 坑 1：吞掉原始堆栈，线上排障两眼一抹黑
- **因与卡点**：告警日志只剩一行 `更新失败: null`，既无异常类也无行号。根源通常是只打 `e.getMessage()` 没传异常对象、转抛 `new BizException("失败")` 时忘了传入原异常 `e`，或在 `finally` 里写 `return` 覆盖吞掉了异常。
- **改法（果）**：日志把 `e` 放末位（`log.error("失败, id={}", id, e)`）；转抛必带原异常 `throw new BizException("更新失败", e)` 保留 **根因链（Cause Chain，串联最初出错点的调用链路）**；严禁在 `finally` 中 `return`。

### 坑 2：循环里拿 `try-catch` 做分支，CPU 飙高还丢堆栈
- **因与卡点**：批量清洗十万条导入文本时，在循环里直接 `try { Integer.parseInt(s); } catch (NumberFormatException e) {}`，遇脏数据耗时飙升。因为每次 `new` 异常都要调 `fillInStackTrace()` 抓取整个线程栈，开销比 `if` 高两个数量级；且高频触发的隐式异常被 HotSpot **JIT（Just-In-Time，即时编译器）** 优化后（默认 `-XX:+OmitStackTraceInFastThrow`），连堆栈都会被省略。
- **改法（果）**：异常只留给“真正意外”。格式校验和常规查无结果，先用轻量 `if` 预检或返回 `Optional`。

---

## 二、Optional 判空：别把“优雅”写成性能炸弹

### 坑 3：`orElse()` 提前求值，命中缓存仍打爆数据库
- **因与卡点**：缓存命中率超 95%，数据库却一直在执行兜底查询，甚至 `orElse(createOrder())` 触发重复下单。根因在于 `orElse(T other)` 是普通方法，Java 会先算完括号实参再传参——**无论 `Optional` 是否有值，括号里的方法必执行**。
- **改法（果）**：兜底涉及计算、建对象或 **I/O（Input/Output，查库或远程调用等输入输出等待）**，一律换接收 **`Supplier`（延迟提供者，可理解为“先打包成函数，真为空时才拆开跑”）** 的 **`orElseGet(() -> ...)`**；纯常量才用 `orElse()`。

### 坑 4：套壳写 `isPresent() + get()`，还塞进字段和入参
- **因与卡点**：为防 **`NPE（NullPointerException，空指针异常）`** 写出 `if (opt.isPresent()) return opt.get();`，或把 `Optional` 放进 **`DTO（Data Transfer Object，数据传输对象）`** 属性导致序列化报错。`Optional` 未实现 `Serializable`，设计初衷**只做方法返回值容器**。
- **改法（果）**：用 `map` / `filter` / `orElseGet` / `orElseThrow` 链式表达；字段和入参老老实实用普通类型。

下面用 **JDK 21 / JDK 25 LTS** 标准代码走通 **坑 1 ~ 坑 4** 闭环：

```java
import java.util.*;

public class ExceptionOptionalSafeDemo {
    record User(long id, String name) {} // JDK 16+ 不可变数据载体
    private static final Map<Long, User> CACHE = Map.of(1L, new User(1L, "OneCoder"));

    // 坑 2 改法：先做轻量 ASCII 数字预检，拒绝循环内靠 NumberFormatException 做分支
    public static int sumValidInts(List<String> inputs) {
        int sum = 0;
        for (String s : inputs) {
            if (s != null && !s.isEmpty() && s.length() <= 9
                    && s.chars().allMatch(c -> c >= '0' && c <= '9')) {
                sum += Integer.parseInt(s);
            }
        }
        return sum;
    }

    // 坑 3 改法：orElseGet 惰性兜底，命中缓存时 loadFromDb 绝不执行
    public static User getUser(long userId) {
        return Optional.ofNullable(CACHE.get(userId)).orElseGet(() -> loadFromDb(userId));
    }

    // 坑 1 改法：转抛异常必须带上原异常 e，留住完整根因链
    private static User loadFromDb(long userId) {
        try {
            if (userId <= 0) throw new IllegalArgumentException("非法ID:" + userId);
            return new User(userId, "DB兜底用户");
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("加载用户失败, id=" + userId, e);
        }
    }

    public static void main(String[] args) {
        System.out.println("合法和=" + sumValidInts(List.of("10", "abc", "25", "")));
        System.out.println("命中=" + getUser(1L) + "，兜底=" + getUser(2L));
        // 坑 4 改法：链式 map + orElseThrow 取代冗长的 isPresent() + get()
        String name = Optional.ofNullable(CACHE.get(1L))
                .map(User::name)
                .orElseThrow(() -> new NoSuchElementException("用户不存在"));
        System.out.println("链式提取=" + name);
    }
}
```

运行验证：脏数据 `"abc"` 零异常跳过；查 `1L` 不触发 `loadFromDb`，仅 `2L` 才落库，性能与排障双闭环。

---

## 三、Stream 流实战：集合转换与并行的三大暗雷

### 坑 5：`Collectors.toMap()` 遇重复 Key 或 `null` Value 直接崩溃
- **因与卡点**：列表转 `Map<Long, String>` 上线后连报 `Duplicate key` 和 `NPE`。两参数 `toMap` 默认禁重键；更隐蔽的是它底层调了 `HashMap.merge()`，源码入口直接校验 `Objects.requireNonNull(value)`——**即便加了合并函数，只要 Value 为 `null` 照样 NPE**！
- **改法（果）**：不保留 `null` 用三参 `Collectors.toMap(UserRow::id, r -> Objects.requireNonNullElse(r.nickname(), ""), (o, n) -> n)`；需保留 `null` 则改用三参 `collect(HashMap<Long, String>::new, (m, r) -> m.put(...), HashMap::putAll)` 绕开 `merge()`。

### 坑 6：升级用 `Stream.toList()`，下游 `add / sort` 当场报错
- **因与卡点**：升级到 **JDK 21 / JDK 25 LTS** 后顺手把 `.collect(Collectors.toList())` 全换成 `.toList()`，下游调用 `.add()` 或 `.sort()` 瞬间抛 `UnsupportedOperationException`。JDK 16+ `Stream.toList()` 返回**不可变集合**（允许含 `null`，但禁增删改），老版 `Collectors.toList()` 也从未保证永远可变。
- **改法（果）**：只读展示放心用 `.toList()`；下游要修改或排序，必须显式写 `.collect(Collectors.toCollection(ArrayList::new))`。

### 坑 7：随手改 `.parallelStream()` 提速，反而拖垮全站
- **因与卡点**：批量查库存把 `.stream()` 改成 `.parallelStream()`，高并发下连带拖垮同进程其他接口。与上一篇 `CompletableFuture` 同根同源——它共用全局唯一的 **`ForkJoinPool.commonPool()`**（默认 `CPU 核数 - 1` 条线程），塞进阻塞 I/O 会立刻占满公共池；往普通 `ArrayList` 并发 `add` 还会引发线程安全错乱。
- **改法（果）**：`parallelStream()` 只用于**纯内存、无状态、大数据量 CPU 密集计算**；涉及远程调用或查库，在 **JDK 21 / JDK 25 LTS** 下果断换 **`CompletableFuture` + 独立池** 或 **虚拟线程执行器**。

下面一段代码走通 **坑 5 ~ 坑 7** 的现代标准改法：

```java
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;

public class StreamPitfallsSafeDemo {
    record UserRow(long id, String nickname) {}

    public static void main(String[] args) throws Exception {
        List<UserRow> rows = List.of(
                new UserRow(1L, "张三"), new UserRow(1L, "张三-最新"), new UserRow(2L, null));

        // 坑 5 改法：HashMap::put 绕开 Map.merge 非空校验，同时新值覆盖同 Key 旧值
        Map<Long, String> userMap = rows.stream().collect(
                HashMap<Long, String>::new, (m, r) -> m.put(r.id(), r.nickname()), HashMap::putAll);
        System.out.println("安全转Map=" + userMap);

        // 坑 6 改法：只读用 toList()；后续要 add/sort 显式收集到 ArrayList
        List<Long> readOnlyIds = rows.stream().map(UserRow::id).distinct().toList();
        List<Long> mutableIds = rows.stream().map(UserRow::id).distinct()
                .collect(Collectors.toCollection(ArrayList::new));
        mutableIds.add(99L); // 安全修改，不触发 UnsupportedOperationException
        System.out.println("只读=" + readOnlyIds + "，可变=" + mutableIds);

        // 坑 7 改法：阻塞 I/O 禁用 parallelStream()，改用 JDK 21/25 虚拟线程隔离并发
        try (ExecutorService vtPool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<String>> futures = readOnlyIds.stream()
                    .map(id -> vtPool.submit(() -> mockRpc(id))).toList();
            List<String> res = new ArrayList<>(); // 主线程顺序收口，零并发写冲突
            for (Future<String> f : futures) res.add(f.get());
            System.out.println("虚拟线程并发结果=" + res);
        }
    }

    private static String mockRpc(long id) throws InterruptedException {
        Thread.sleep(50); // 模拟远程 I/O 等待
        return "user-" + id + ":OK";
    }
}
```

运行结果：`userMap` 稳定产出 `{1=张三-最新, 2=null}`；`mutableIds` 正常追加 `99L`；并发 I/O 在虚拟线程中 ~50ms 收口且丝毫不污染公共池。

---

## 小结与下篇预告

把这 **7 条避坑速查** 纳入日常 Code Review，能挡掉大半低级线上故障：

| 模块 | 高频踩坑 | 一句话标准改法 |
| :--- | :--- | :--- |
| **异常** | 1. 吞堆栈 / 2. 循环拿异常当 `if` | 日志与转抛必传 `e`；常规校验先用 `if` 预检 |
| **Optional** | 3. `orElse` 提前执行 / 4. 塞字段或 `isPresent+get` | 耗时或 I/O 兜底改 `orElseGet`；仅作返回值并链式处理 |
| **Stream** | 5. `toMap` 重键或空值 / 6. 误改 `toList()` / 7. 并行流做 I/O | `HashMap::put` 或兜底转 Map；要改转 `ArrayList`；I/O 换虚拟线程或独立池 |

> 👉 **下篇预告**：业务代码的暗坑排完了，如果线上突发 **`OutOfMemoryError`（内存溢出）**，对象到底堆在哪块内存里、如何快速定位？下一篇进入 **《Java 核心基石（九）：通俗看懂 JVM 运行时内存结构与 4 种常见 OOM 排查思路》**，欢迎继续追更！
