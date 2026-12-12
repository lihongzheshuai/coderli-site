---
layout: post
title: "JVM 与 Netty 调优（一）：分代 ZGC 原理拆解——对比 G1GC 的停顿、内存与选型参数"
date: 2026-12-12 10:00 +0800
author: onecoder
comments: true
slug: jvm-netty-01-generational-zgc-vs-g1-selection
categories: ["Java技术研究", "JVM 与 Netty 调优系列"]
series: "JVM 与 Netty 调优系列"
series_order: 1
tags: ["Java", "JVM", "ZGC", "G1GC", "性能优化"]
description: "《JVM 与 Netty 调优系列》开篇：从线上 P99 延迟尖刺切入，用大白话拆解分代 ZGC 的染色指针、读/写屏障与 JDK 21→25 演进，给出 G1GC vs 分代 ZGC 选型权衡表、压测验证代码与可直接复用的生产 JVM 启动参数模板。"
---

前一个系列我们把虚拟线程与线程池隔离理顺了，可上线后你仍可能撞见另一种让人头疼的“毛刺”：**一台 16 GB 堆内存的网关或交易服务，平时平均响应不到 10 毫秒，可一到业务高峰，监控曲线每隔几分钟就蹦出一根 150–300 毫秒的尖刺，上游跟着超时重试。**

查数据库不慢、CPU 也没跑满，翻开 GC 日志才找到元凶：默认垃圾收集器 **G1GC（Garbage-First，JDK 9 起 JVM 默认收集器）** 在整理大堆内存时触发了 **STW（Stop-The-World，暂停全部业务线程）**。作为全新系列开篇，今天我们一次讲透：**分代 ZGC 凭什么把停顿压进 1 毫秒？为什么不能无脑替换 G1？生产参数又该怎么配？**

> 📚 **《JVM 与 Netty 调优系列》连载目录**
> - **第 1 篇（本文）**：JVM 与 Netty 调优（一）：分代 ZGC 原理拆解——对比 G1GC 的停顿、内存与选型参数
> - **第 2 篇（预告）**：JVM 与 Netty 调优（二）：彻底分清 Netty 三层零拷贝——DirectBuffer、CompositeByteBuf 与 sendfile
> - **第 3 篇（预告）**：JVM 与 Netty 调优（三）：Netty 堆外内存（DirectByteBuf）泄漏线上排查全流程

<!--more-->

## 一、先看病根：G1GC 为什么躲不开几十到上百毫秒毛刺？

G1GC 其实已经做了大量并发优化：它把整块堆切成一个个小格子（Region），哪块垃圾多就优先回收哪块，而且“找出哪些对象还活着（并发标记）”也早已放到后台与业务线程并行。

可它依然躲不开明显停顿，**底层卡点就在最耗时的“搬家（Evacuation，把存活对象复制到空闲格子并修正引用）”阶段——G1 搬家时必须全员 STW。**

用大白话打个比方：这就像仓库理货员要把旧货架上的箱子挪到新货架。**如果一边挪箱子，一边还放任业务工人照着旧货位单往箱子里改数据，改完的数据就会留在旧地址上彻底写丢！** 为保内存绝对安全，G1 只能吹哨让所有业务线程原地暂停，等活对象搬完、引用改完再放行。

因果一目了然：当堆变大（16 GB、32 GB）、高峰期单次要搬的存活对象增多，或空闲格子不足触发搬家失败（Evacuation Failure）甚至退化成 Full GC 时，这声“立正哨”就会越吹越久，轻松冲破 G1 默认的 200 ms 目标（`-XX:MaxGCPauseMillis=200`），把接口 P99 / P999 拖出高耸的尖刺。

---

## 二、分代 ZGC 如何破局：染色指针、读屏障与 JDK 21 → 25 演进

既然 G1 卡在“搬家必须停服”，**ZGC（Z Garbage Collector，超低延迟可扩展垃圾收集器）** 的解法非常彻底：**连“对象搬家（并发转移）”也放到后台和业务线程同时干**，STW 只剩扫描线程栈根引用等极轻动作，停顿通常在 **0.05–0.5 毫秒**，而且**几乎不随堆大小恶化**（4 GB 和 64 GB 堆量级相近）。

### 1. 怎么做到“边跑业务边搬家”不写串？

全靠一对黄金搭档——**染色指针**与**读屏障**：

- **染色指针（Colored Pointers，把状态直接贴在指针上）**：64 位机器里一个对象引用占 64 位，实际寻址根本用不完。ZGC 把富余的几位拿来做“彩色标签（元数据标志位）”，直接记录在指针本身，标明对象“是否已标记存活”“是否已搬新家”。（早期不分代 ZGC 用多重虚拟内存映射实现染色，曾让 `top`/`ps` 看到的内存虚高 3 倍；**分代 ZGC 已取消多重映射**，监控看到的物理内存回归真实。）
- **读屏障（Load Barrier）与指针自愈**：业务代码每从堆对象读取一个引用字段（如 `order.user`），JVM 会插入几条极轻的 CPU 检查指令，就像门卫瞄一眼通行证颜色：
  1. **颜色正常（绝大多数情况）**：直接放行，几乎无感；
  2. **颜色异常（对象正在或已经搬家）**：门卫立刻查一下 **转发表（Forwarding Table，搬家新地址登记本）** 返回新地址，并**顺手把字段里的旧地址改成新地址、恢复正常颜色**——这就是 **指针自愈（Self-Healing）**，下次再读零额外查表！

### 2. 为什么必须“分代”？看清 JDK 21 → 25 演进红线

服务端程序普遍符合**弱分代假说（大部分对象朝生夕死，如请求 DTO、JSON 临时对象活不过几毫秒，只有少数本地缓存长期常驻）**。旧版不分代 ZGC 每次都要新老对象全堆混扫，白烧 CPU 且易回收不及。于是 OpenJDK 用四个版本完成彻底分代化：

- **JDK 21 LTS（JEP 439）**：首推 **分代 ZGC（Generational ZGC）**，划分逻辑新生代与老年代，高频专收短命垃圾，并新增**写屏障（Store Barrier）**追踪跨代引用、分担高频读屏障里的标记工作。OpenJDK 在 Cassandra 基准中实测：分代 ZGC 用 **1/4 的堆**跑出旧版 **4 倍吞吐**，停顿仍稳压 1 ms 内。**注意：JDK 21 默认还是旧版，必须写 `-XX:+UseZGC -XX:+ZGenerational`。**
- **JDK 23（JEP 474）**：分代模式成为默认，废弃旧模式。
- **JDK 24（JEP 490）**：**彻底删除不分代 ZGC 代码**，从此 ZGC 只有分代版。
- **JDK 25 LTS**：首个原生且唯一内置分代 ZGC 的长期支持版本（还重构了页分配器 JDK-8350441 优化内存复用）。**此时只写 `-XX:+UseZGC` 即可**；升级 JDK 25+（到 JDK 26 该参数已彻底过期）时，切记删掉旧脚本里的 `-XX:+ZGenerational`。

---

## 三、别盲目切换：G1GC vs 分代 ZGC 选型权衡与两颗暗雷

工程里没有免费午餐，先用一表看清两者的真实取舍：

| 对比维度 | G1GC（默认收集器） | 分代 ZGC（JDK 21+ / 25 LTS） |
| :--- | :--- | :--- |
| **典型 STW 停顿** | 10–200 ms（大堆/高峰偶发数百 ms） | **通常 < 0.5 ms**（亚毫秒级，不随堆变大恶化） |
| **堆内存占用** | **更省内存**（<32 GB 默认开 4 字节压缩指针） | **偏高 20%–35%**（强制关压缩指针，引用占 8 字节） |
| **吞吐与 CPU** | 中小堆短命对象吞吐略高（约 5%–10%） | 读写屏障略耗 CPU，但**大存活集/高晋升**可能反超 |
| **核心隐藏风险** | Mixed GC / Full GC 导致 P99 突然飙升 | 堆余量或 CPU 不足触发 **Allocation Stall（分配停顿）** |
| **推荐场景** | 2–8 GB 中小堆、批处理、常规 CRUD 服务 | 网关、风控、交易、实时检索、8 GB+ 严卡 P99 服务 |

线上迁移 ZGC 最容易翻车的，正是表里的 **两颗暗雷**：

1. **暗雷一：默认关闭压缩指针（`UseCompressedOops = false`），堆凭空变胖 20%–35%**。G1 在 32 GB 以下用 4 字节存对象引用，而 ZGC 必须用 64 位（8 字节）完整指针来塞染色位。若服务里满是 `HashMap`、链表、ORM 缓存这类指针密集结构，拿 G1 的 `-Xmx` 原样照搬去压测 ZGC，极易内存吃紧！
2. **暗雷二：隐形杀手——`Allocation Stall`（分配停顿）**。如果堆太抠门或 CPU 打满，业务造垃圾速度超过 ZGC 后台清理速度，申请新内存的线程会被迫挂起干等。**最坑的是它只卡住分配线程，绝不计入 GC STW 停顿指标！** GC 监控显示 0.1 ms、接口却卡 80 ms，八成就是撞上了 `Allocation Stall`。

---

## 四、动手闭环：验证代码 + 可直接复用的生产参数模板

下面这段 35 行小代码模拟最典型的线上负载：**常驻 15 万条老年代缓存，同时高频创建短命 64 KB 请求块**，直接输出业务视角最大单次分配毛刺，帮你亲眼核验停顿差异：

```java
import java.util.ArrayList;
import java.util.List;

// 编译：javac GcPauseCompareDemo.java
// 测 G1：java -Xms1g -Xmx1g -XX:+UseG1GC -Xlog:gc* GcPauseCompareDemo
// 测分代 ZGC(JDK 25)：java -Xms1g -Xmx1g -XX:+UseZGC -Xlog:gc* GcPauseCompareDemo
// 测分代 ZGC(JDK 21)：额外加上 -XX:+ZGenerational
public class GcPauseCompareDemo {
    // 静态列表持有常驻缓存，模拟约 300MB 的老年代长期存活对象
    private static final List<byte[]> LIVE_CACHE = new ArrayList<>();

    public static void main(String[] args) {
        // 1. 预热老年代：放入 15 万个 2KB 缓存块，制造真实老年代与晋升压力
        for (int i = 0; i < 150_000; i++) {
            LIVE_CACHE.add(new byte[2 * 1024]);
        }
        System.out.println("缓存预热完成，开始 10 秒高频请求分配压测...");

        long endAt = System.nanoTime() + 10_000_000_000L; // 压测 10 秒
        long maxAllocNs = 0;                               // 记录业务视角最大单次卡顿
        long count = 0;

        // 2. 高频创建朝生夕死的 64KB 临时数组，模拟接口 JSON / DTO 分配
        while (System.nanoTime() < endAt) {
            long t0 = System.nanoTime();
            byte[] buf = new byte[64 * 1024]; // 本轮循环结束即成新生代垃圾
            buf[0] = (byte) count;            // 防止 JIT 编译器消除无用分配
            long cost = System.nanoTime() - t0;
            if (cost > maxAllocNs) maxAllocNs = cost;
            count++;
        }

        // 3. 输出吞吐总量与最大毛刺，对照 GC 日志交叉核验
        System.out.printf("完成分配 %d 次，最大单次毛刺: %.2f ms%n",
                count, maxAllocNs / 1_000_000.0);
    }
}
```

跑完重点核对 **两条闭环指标**：一是对比控制台最大毛刺与日志里 `Pause` 停顿（分代 ZGC 常规停顿都在 **0.05–0.3 ms**）；二是务必搜索 ZGC 日志确认零 **`Allocation Stall`**——一旦出现，首选动作就是把 `-Xmx` 往上多留 20%–30% 堆余量。

确认选型后，下面两套 **生产级 bash 启动模板** 可直接按容器规格微调复用：

```bash
# =====================================================================
# 模板 A：G1GC 通用稳妥版（2G~8G 中小堆、常规 CRUD/批处理、内存偏紧首选）
# =====================================================================
G1_OPTS=(
  -Xms4g -Xmx4g                                # 锁死堆上下限，避免运行期扩缩容抖动
  -XX:+UseG1GC                                 # 显式指定 G1GC
  -XX:MaxGCPauseMillis=100                     # 目标停顿 100ms（别设太低如 10ms 以免伤吞吐）
  -XX:+HeapDumpOnOutOfMemoryError              # OOM 自动保存堆快照便于事后排障
  -XX:HeapDumpPath=/var/log/app/oom.hprof      # 容器环境请挂载持久化目录
  -Xlog:gc*:file=/var/log/app/gc.log:time,uptime,level,tags:filecount=10,filesize=50m
)
java "${G1_OPTS[@]}" -jar app.jar

# =====================================================================
# 模板 B：分代 ZGC 低延迟版（网关、风控、交易、8G+ 大堆严卡 P99 首选）
# 注：按 JDK 25 LTS 编写；若仍在 JDK 21，请在数组中追加 -XX:+ZGenerational
# =====================================================================
ZGC_OPTS=(
  -Xms12g -Xmx12g                              # 比原 G1 堆多预留 20%~30% 余量，锁死防抖动
  -XX:SoftMaxHeapSize=10g                      # 软上限：平时尽量压在 10G，突发允许冲至 12G 防 Stall
  -XX:+UseZGC                                  # JDK 23/24/25 原生即分代 ZGC，无需 ZGenerational
  -XX:+AlwaysPreTouch                          # 启动时预先摸热物理内存页，消除运行期缺页中断毛刺
  -XX:+HeapDumpOnOutOfMemoryError              # 保留 OOM 快照兜底
  -XX:HeapDumpPath=/var/log/app/oom.hprof
  # 滚动记录完整 GC 日志，线上重点监控是否出现 Allocation Stall
  -Xlog:gc*:file=/var/log/app/gc.log:time,uptime,level,tags:filecount=10,filesize=50m
)
java "${ZGC_OPTS[@]}" -jar app.jar
```

> 💡 **弹性省内存技巧**：若服务潮汐明显、想低峰期归还空闲内存给宿主机，可把模板 B 设为 `-Xms4g -Xmx12g` 并去掉 `-XX:+AlwaysPreTouch`（ZGC 默认开启 `-XX:+ZUncommit`，空闲超 `-XX:ZUncommitDelay=300` 秒自动归还 OS）；追求极致稳态零毛刺则保持 `-Xms = -Xmx` 加 `-XX:+AlwaysPreTouch`。

---

## 小结与下篇预告

一句话收拢今天的核心因果与落地底线：
1. **懂原理**：G1 在“对象搬家”时必须 STW，分代 ZGC 用**染色指针 + 读/写屏障 + 指针自愈**实现并发搬家，把停顿稳压在 1 毫秒内。
2. **踩准版本**：JDK 21 用 `-XX:+UseZGC -XX:+ZGenerational`，JDK 25 LTS 直接写 `-XX:+UseZGC`。
3. **守好底线**：中小堆省钱继续用 G1；严卡 P99 上分代 ZGC 时预留 **20%–35% 堆余量**对冲关闭压缩指针，压测务必死盯零 **`Allocation Stall`**。

> 👉 **下篇预告**：搞定了 JVM 堆内的垃圾回收停顿，下一个吃掉高并发网关性能的“隐形大户”就是网络数据包在内核与堆内存之间的反复拷贝！下一篇 **《JVM 与 Netty 调优（二）：彻底分清 Netty 三层零拷贝——DirectBuffer、CompositeByteBuf 与 sendfile》**，带你用大白话一次理清三套最易混淆的“零拷贝”。
