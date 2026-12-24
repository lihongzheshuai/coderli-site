---
layout: post
title: "Java 核心基石（十）：大对象、字符串拼接与序列化——Java 业务代码立竿见影的性能优化清单"
date: 2026-12-24 16:00 +0800
author: onecoder
comments: true
slug: java-core-10-daily-java-perf-checklist
categories: ["Java技术研究", "Java核心集合与并发基石系列"]
series: "Java 核心集合与并发基石系列"
series_order: 10
tags: ["Java", "性能优化", "工程实践", "GC"]
description: "接口逻辑简单却频发 GC 与延迟毛刺？本文基于 JDK 21/25 LTS，梳理字符串拼接、集合预分配、大结果集流式处理、JSON 与正则复用及延迟日志 5 项立竿见影的业务代码优化清单。"
---

很多 Java 接口变慢，并非算法复杂，而是**几行顺手写法在暗中狂造临时对象**。流量上来后年轻代迅速打满、**GC（垃圾回收）**频发，P99 延迟跟着剧烈抖动。

上一篇讲清了 JVM 内存区域与 OOM 排查，作为系列收官篇，这篇回到业务代码本身。本文基于 **JDK 21 / JDK 25 LTS** 与现代依赖（Jackson 2.x/3.x、SLF4J 2.x），按 **“卡点（因） → 底层开销 → 现代改法（果） → 代码闭环”**，给出一份 5 项立竿见影的优化清单。

> 📚 **《Java 核心集合与并发基石系列》连载目录（共 10 篇 · 已完结）**
> - **第 1 篇**：[Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透](/java-core-01-arraylist-vs-linkedlist/)
> - **第 2 篇**：[Java 核心基石（二）：HashMap 底层原理解密——数组、链表、红黑树与扩容机制通俗图解](/java-core-02-hashmap-internals-resize/)
> - **第 3 篇**：[Java 核心基石（三）：为什么多线程不能直接用 HashMap？ConcurrentHashMap 并发安全演进实战](/java-core-03-concurrenthashmap-safety/)
> - **第 4 篇**：[Java 核心基石（四）：ThreadLocal 到底怎么传递上下文？弱引用与线程池内存泄漏避坑指南](/java-core-04-threadlocal-memory-leak/)
> - **第 5 篇**：[Java 核心基石（五）：synchronized 没你想的那么慢——锁升级、可见性与 volatile 区别一次讲清](/java-core-05-synchronized-and-volatile/)
> - **第 6 篇**：[Java 核心基石（六）：线程池 ThreadPoolExecutor 7 大核心参数与生产配置模板](/java-core-06-threadpoolexecutor-guide/)
> - **第 7 篇**：[Java 核心基石（七）：CompletableFuture 异步编排实战——接口聚合耗时从 900ms 压到 300ms](/java-core-07-completablefuture-orchestration/)
> - **第 8 篇**：[Java 核心基石（八）：Java 异常处理、Optional 与 Stream 流实战中的 7 个高频踩坑](/java-core-08-exception-optional-stream-pitfalls/)
> - **第 9 篇**：[Java 核心基石（九）：通俗看懂 JVM 运行时内存结构与 4 种常见 OOM 排查思路](/java-core-09-jvm-memory-and-oom-basics/)
> - **第 10 篇（本文）**：Java 核心基石（十）：大对象、字符串拼接与序列化——Java 业务代码立竿见影的性能优化清单

<!--more-->

## 一、字符串拼接与集合预分配：掐断无谓拷贝与扩容

### 1. 区分“单行 `+`”与“循环 `+=`”，提前给 `StringBuilder` 定容
- **因与卡点**：老教材常一刀切禁止用 `+` 拼串，这是 **JDK 8 时代的旧经验**。从 JDK 9 到如今的 **JDK 21 / JDK 25**，单行 `a + b + c` 已由 `invokedynamic`（`StringConcatFactory`，运行时按总长度一次分配 `byte[]`）接管，反而比手写 `StringBuilder` 更省开销。**真正要命的是循环里的 `res += item`**：JVM 只能优化单次拼接，每轮循环仍会把此前结果全量重拷一遍，临时内存分配退化为 `O(N²)`。
- **改法（果）**：单行放心用 `+`；循环拼接必须在循环外建 **`new StringBuilder(预估长度)`**，避免底层数组从 16 字节一路倍增拷贝。按分隔符拼列表直接用 `String.join(",", list)`。

### 2. 集合预分配：告别 `new HashMap<>(n)` 的扩容暗坑
- **因与卡点**：已知装 1 万条数据却写无参 `new ArrayList<>()` 或 `new HashMap<>()`，会触发多次 1.5 倍/2 倍数组拷贝与哈希重排。更隐蔽的是旧写法 `new HashMap<>(1000)`：传入的是桶数组长度而非元素个数，按 `0.75` **负载因子（触发扩容的装填比例）**算，装到 768 条仍会被迫扩容。
- **改法（果）**：`ArrayList` 传目标大小 `new ArrayList<>(n)`；**JDK 19+（JDK 21/25 原生标配）**直接用工厂方法 **`HashMap.newHashMap(n)`** 与 **`HashSet.newHashSet(n)`**，内部自动换算好不触发扩容的初始桶容量，告别早年手写 `(int)(n / 0.75f) + 1` 的老套路。

---

## 二、远离大对象：别把大结果集一次查进内存

- **因与卡点**：导出报表或跑批时，一条无分页 SQL 把 20 万条订单一次查进 `List`，再拼成几十 MB 的大 JSON。监控会立刻出现老年代飙升、长停顿甚至 OOM。
- **底层卡点**：**JDK 21 / JDK 25 默认的 G1 回收器**把堆分成等大的 **Region（内存分区，如 4 GB 堆默认每块 2 MB）**。单个数组或对象达到 **Region 一半以上**即为 **Humongous Object（巨型对象）**，直接塞进老年代连续分区，极易碎片化并诱发高频回收（即便 JDK 21+ 支持 Full GC 兜底挪动巨型对象，也会带来秒级 STW 全线程停顿）。
- **改法（果）**：改用 **Keyset 游标分页**（`WHERE id > ? ORDER BY id LIMIT 500`）分批拉取，配合 JDBC 流式游标或 MyBatis `Cursor` 边读边往 `OutputStream` 写出，把峰值堆内存压成恒定的小批次体积。

---

## 三、序列化复用、正则预编译与 SLF4J 2.x 延迟日志

### 1. JSON 序列化：严禁在方法内 `new ObjectMapper()`
- **因与卡点**：每次调用都新建映射器，会反复扫描模块、重建反射元数据缓存与内部缓冲区，高并发下 CPU 被大量浪费在重复初始化上。
- **改法（果）**：主流 **Jackson 2.x（LTS 2.18 / 2.21，`com.fasterxml.jackson`）** 将配置好的 `ObjectMapper` 作为全局单例（`static final` 或 Spring Bean）复用，运行期绝不再动态修改配置；新项目采用 **Jackson 3.x（LTS 3.1，`tools.jackson`）** 时，`JsonMapper.builder().build()` 已从设计上保证**完全不可变且线程安全**。

### 2. 正则表达式：高频场景务必预编译 `Pattern`
- **因与卡点**：循环或接口里反复调 `str.matches()`、`str.replaceAll()`，每次都会重建 **NFA（非确定有限自动机，负责正则匹配的状态机）**，徒增大量短命对象（注：单字符非元字符的 `split(",")` 有 JDK 快路径，复杂正则没有）。
- **改法（果）**：提为 `private static final Pattern` 常量复用，常见校验吞吐量直接提升 **5–20 倍**。

### 3. 日志占位符与延迟求值：防“关了 DEBUG 仍在白算”
- **因与卡点**：就算不用 `+` 而改写 `log.debug("req={}", toJson(req))`，Java 在进入 `debug()` 前仍会**先执行完实参里的 `toJson(req)`**——线上日志级别是 `INFO`，CPU 和内存依然白烧。
- **改法（果）**：简单变量用 `{}` 占位符即可；只要参数涉及方法计算或 JSON 序列化，在 **SLF4J 2.x（Spring Boot 3+/4+ 默认标配）** 中直接使用流式延迟 API **`log.atDebug().addArgument(() -> toJson(req))`**，仅当 `DEBUG` 开启时才执行 Lambda，零白算开销。

| 优化项 | 低效写法 | 现代标准改法（JDK 21/25） | 典型量化收益 |
| :--- | :--- | :--- | :--- |
| **循环拼串** | 循环内 `res += s` | 循环外 `new StringBuilder(cap)` | 内存分配 `O(N²) → O(N)`，万级循环提速百倍 |
| **集合预分配** | `new HashMap<>()` / `new HashMap<>(n)` | `HashMap.newHashMap(n)` / `new ArrayList<>(n)` | 消除扩容拷贝，减少 30%–60% 临时数组 |
| **大结果集** | 一次查全表进大 `List` | Keyset 分页（每批 500）+ 流式写出 | 避开 G1 巨型对象，峰值堆压降 90%+ |
| **JSON 与正则** | 方法内 `new ObjectMapper()` / `matches()` | 单例 `JsonMapper` + `static final Pattern` | 吞吐提升 5–50 倍，显著削峰 CPU |
| **DEBUG 日志** | `log.debug("x={}", toJson(obj))` | SLF4J 2.x `atDebug().addArgument(() -> ...)` | `INFO` 级别下彻底清零无效序列化开销 |

---

## 四、代码闭环：动手对比与生产规范模板

先用一段零依赖的 **JDK 21 / JDK 25** 代码对比“循环拼串、Map 预分配、正则预编译”，本地可直接跑出量级差距：

```java
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

public class DailyPerfChecklistDemo {
    // 1. 预编译正则为常量，避免高频调用 String.matches() 反复构建状态机
    private static final Pattern ORDER_NO = Pattern.compile("^ORD-\\d{8}-\\d{4}$");

    public static void main(String[] args) {
        int n = 15_000;

        // 2. 反例：循环内 += 导致 O(N^2) 字节数组拷贝
        long t1 = System.nanoTime();
        String bad = "";
        for (int i = 0; i < n; i++) bad += "item" + i + ",";
        long badMs = (System.nanoTime() - t1) / 1_000_000;

        // 3. 正例：循环外预分配 StringBuilder，一次分配到底（O(N)）
        long t2 = System.nanoTime();
        StringBuilder sb = new StringBuilder(n * 10);
        for (int i = 0; i < n; i++) sb.append("item").append(i).append(',');
        String good = sb.toString();
        long goodMs = (System.nanoTime() - t2) / 1_000_000;

        // 4. JDK 19+ 精准预分配 HashMap，装满 n 条全程零扩容
        Map<Integer, String> map = HashMap.newHashMap(n);
        for (int i = 0; i < n; i++) map.put(i, "v" + i);

        boolean ok = ORDER_NO.matcher("ORD-20261224-0001").matches();
        System.out.printf("拼串: += %dms vs SB %dms | 一致=%b | 正则=%b | Map=%d%n",
                badMs, goodMs, bad.length() == good.length(), ok, map.size());
    }
}
```

15,000 次循环下，`+=` 会反复拷贝上亿字节临时数组，耗时轻松到数百毫秒；而预分配 `StringBuilder` 通常仅需 1–2 毫秒。再看生产环境里把 **单例 JSON 映射器、Keyset 分批流式写出、SLF4J 2.x 延迟日志** 串成闭环的标准写法：

```java
public class OrderExportService {
    // 单例复用映射器（Jackson 2.x 为 com.fasterxml.jackson；3.x 为 tools.jackson 不可变实现）
    private static final ObjectMapper MAPPER = JsonMapper.builder().build();
    private static final int BATCH_SIZE = 500; // 控制单批大小，远离 G1 巨型对象阈值

    public void exportOrders(OrderRepo repo, OutputStream out, Logger log) throws IOException {
        long lastId = 0L; // 主键游标，替代高成本深度 OFFSET 分页
        try (var gen = MAPPER.createGenerator(out)) {
            gen.writeStartArray();
            while (true) {
                List<OrderDTO> batch = repo.findNextBatch(lastId, BATCH_SIZE);
                if (batch.isEmpty()) break;
                for (OrderDTO dto : batch) MAPPER.writeValue(gen, dto); // 边读边流式写出

                lastId = batch.getLast().id(); // JDK 21 SequencedCollection.getLast()
                long cursor = lastId;
                // SLF4J 2.x 延迟求值：INFO 级别下不会执行 Lambda，杜绝无效 JSON 序列化
                log.atDebug().setMessage("导出游标 id={}，首条={}")
                   .addArgument(cursor)
                   .addArgument(() -> safeToJson(batch.getFirst()))
                   .log();
            }
            gen.writeEndArray();
        }
    }

    private String safeToJson(OrderDTO dto) {
        try { return MAPPER.writeValueAsString(dto); }
        catch (Exception e) { return "serialize_error"; }
    }
}
```

顺带一提 **JDK 25 LTS** 的免费红利：小对象密集且堆吃紧的服务，可开启已转正的 **紧凑对象头（JEP 519，`-XX:+UseCompactObjectHeaders`）**，将对象头压至 8 字节，免改代码即可常见省下 10%–20% 堆占用与 GC 次数。

---

## 小结与下篇预告

至此，10 篇 **《Java 核心集合与并发基石系列》** 正式完结。日常 Code Review 时只需盯住三点，就能拦住八成业务性能隐患：
1. **盯循环**：查有没有 `+=` 拼串、未定容集合、`str.matches()` 或局部 `new ObjectMapper()`；
2. **盯读写**：查有没有无分页全量拉表、把大结果集拼成巨型对象；
3. **盯日志**：查 `DEBUG` 实参里有没有隐藏的 `toJson()` 等重计算，改用 SLF4J 2.x 延迟 Lambda。

> 👉 **下篇预告（新系列开启）**：打牢了 Java 集合、并发与 JVM 基石，下一站我们正式迈入 AI 工程落地！全新连载 **《Java 接入 AI 架构（一）：Spring AI 核心抽象——ChatClient 流式调用与强类型结构化输出》** 即将上线，带 Java 团队不切 Python、稳妥打通企业级大模型接入第一关，欢迎继续追更！
