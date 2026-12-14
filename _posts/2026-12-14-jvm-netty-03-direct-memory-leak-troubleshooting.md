---
layout: post
title: "JVM 与 Netty 调优（三）：Netty 堆外内存（DirectByteBuf）泄漏线上排查全流程"
date: 2026-12-14 16:00 +0800
author: onecoder
comments: true
slug: jvm-netty-03-direct-memory-leak-troubleshooting
categories: ["Java技术研究", "JVM 与 Netty 调优系列"]
series: "JVM 与 Netty 调优系列"
series_order: 3
tags: ["Java", "Netty", "堆外内存", "内存泄漏", "线上排障"]
description: "从堆内存平稳容器却 OOMKilled 切入，讲透 DirectByteBuf 漏调 release 的经典根源，并给出容器 RSS、JVM NMT 与 ResourceLeakDetector 三步线上排查闭环。"
---

上一篇讲到，Netty 为了省去“堆内 ↔ 堆外”拷贝，默认把网络缓冲放在 **堆外直接内存（DirectByteBuf，JVM 堆外由操作系统直接分配的内存）** 里。吞吐确实提上去了，可线上也常撞见一种棘手故障：

**监控里 JVM 堆内存平稳如水、GC 毫无压力，容器内存却像爬楼梯一样只升不降，几小时后被 Kubernetes 直接 `OOMKilled`（内存超限被内核强杀，退出码 137），或直接抛出 `OutOfDirectMemoryError`。**

此时 `jmap` 导出的堆快照里往往风平浪静——因为**内存压根没漏在堆内**。今天把堆外内存为何会漏、以及线上三步排查闭环一次讲透。

> 📚 **《JVM 与 Netty 调优系列》连载目录**
> - **第 1 篇**：[JVM 与 Netty 调优（一）：分代 ZGC 原理拆解——对比 G1GC 的停顿、内存与选型参数](/jvm-netty-01-generational-zgc-vs-g1-selection/)
> - **第 2 篇**：[JVM 与 Netty 调优（二）：彻底分清 Netty 三层零拷贝——DirectBuffer、CompositeByteBuf 与 sendfile](/jvm-netty-02-zero-copy-three-layers/)
> - **第 3 篇（本文）**：JVM 与 Netty 调优（三）：Netty 堆外内存（DirectByteBuf）泄漏线上排查全流程

<!--more-->

## 一、堆外为何会漏？根源全在 `refCnt` 引用计数

用大白话分清堆内与堆外的回收差别：
- **堆内对象** 像食堂餐盘，用完放桌上，保洁（GC）会自动收走；
- **Netty 池化 `DirectByteBuf`** 像共享充电宝，Netty 给每块缓冲挂了 **引用计数（`refCnt`，记录当前几处代码正在占用它）**。新分配时 `refCnt = 1`，用完必须显式调用 `release()` 减到 `0`，内存才会归还内存池复用。

**漏调 `release()` 的直接后果**：堆内那个小小的 `ByteBuf` 外壳会被 GC 回收，但它背后的堆外内存却**永远没还回内存池**。流量每过一笔就漏一块，Netty 只能不断向 OS 申请新块，最终撞破 `-XX:MaxDirectMemorySize` 报 `OutOfDirectMemoryError`，或先撑爆容器配额被 `OOMKilled`。

线上 90% 的泄漏集中在这三个写法坑：
1. **继承 `ChannelInboundHandlerAdapter` 却早退或抛异常**：与自带 `finally` 释放的 `SimpleChannelInboundHandler` 不同，前者要求手写释放。一旦参数校验失败直接 `return` 或中途抛异常，末尾的 `release()` 根本跑不到。
2. **切片或跨线程丢任务没配对释放**：调用 `retainedSlice()`、`retain()` 让 `refCnt + 1`，或把 `ByteBuf` 丢给业务线程池，超时丢弃时忘了补 `release()`。
3. **出站拦截吞掉了消息**：自定义 `ChannelOutboundHandler` 中断发送、未继续 `ctx.write(msg)` 时，同样必须释放原 `msg`。

记死一条铁律就能根治：**谁是最后一个消费这块 `ByteBuf` 的人，谁就必须在 `try...finally` 里兜底 `ReferenceCountUtil.release(msg)`**；若已通过 `ctx.fireChannelRead(msg)` 原样移交下游，就绝不要再重复释放。

下面这段实战模板同时示范了安全早退、透传移交，以及排障最管用的 `touch()` 轨迹埋点：

```java
import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInboundHandlerAdapter;
import io.netty.util.ReferenceCountUtil;

public class SafePacketHandler extends ChannelInboundHandlerAdapter {

    @Override
    public void channelRead(ChannelHandlerContext ctx, Object msg) {
        // 标记所有权是否已移交给下游；默认由当前节点兜底释放
        boolean forwarded = false;
        try {
            // 关键排查埋点：留下业务标签，开启泄漏追踪时日志会直接打印此行提示
            ReferenceCountUtil.touch(msg, "SafePacketHandler.channelRead 入口");

            if (!(msg instanceof ByteBuf buf)) {
                // 非字节消息直接透传，释放责任同步移交给下游 Handler
                forwarded = true;
                ctx.fireChannelRead(msg);
                return;
            }

            // 经典翻车点：长度不足直接 return；若无外层 finally，这里必漏堆外内存！
            if (buf.readableBytes() < 4) {
                return;
            }

            if (buf.getInt(buf.readerIndex()) == 0xCAFEBABE) {
                // 校验通过后移交下游处理，先置标志再 fireChannelRead
                forwarded = true;
                ctx.fireChannelRead(buf);
            }
            // 非法魔数包不透传，离开 try 后由 finally 统一安全回收
        } finally {
            // 只要未移交下游（含早退、丢弃或异常中断），兜底归还引用计数
            if (!forwarded) {
                ReferenceCountUtil.release(msg);
            }
        }
    }
}
```

因果非常清晰：无论走早退、丢弃还是异常分支，只要 `forwarded` 为 `false`，`finally` 必将 `refCnt` 归零；移交下游后也不致误触二次释放报错（`IllegalReferenceCountException`）。

---

## 二、线上排障三步法：RSS → NMT → 调用栈

线上告警时切忌盲目重启或全量开启重型追踪拖垮业务，按**先定性、再核账、后抓栈**三步稳步收网：

### 第一步：核对容器 RSS 与 Netty 水位，锁定“堆外在涨”

先对照三项指标：
1. **容器物理内存（RSS，Resident Set Size，进程实际占用的物理内存）**：查监控或容器内 `memory.current`。
2. **JVM 堆使用量**：看 `jstat -gc <pid>`。若堆曲线平稳而 RSS 持续爬坡，直接放弃堆 Dump，切入堆外排查。
3. **Netty 自记账堆外水位**：暴露 `PlatformDependent.usedDirectMemory()` 与 `maxDirectMemory()` 指标。

> 💡 **避坑盲区**：默认配置下（`io.netty.maxDirectMemory` 为 `-1`），Netty 申请无 Cleaner 的堆外缓冲并自行计数，**不会出现在 JDK 的 `BufferPoolMXBean("direct")` 里**！若未显式收紧上限，JDK 自身 DirectBuffer 与 Netty 堆外各自按 `-XX:MaxDirectMemorySize` 计算，合计可能达两倍上限而率先撑爆容器。

### 第二步：用 JVM NMT 打基线做差值，排除 JNI 干扰

接着用 HotSpot 内置的 **NMT（Native Memory Tracking，JVM 本地内存追踪）** 算清账本。它必须在启动时加 `-XX:NativeMemoryTracking=summary`（约 5%–10% CPU 开销，不支持运行中开启），预热稳态后打一次基线，间隔几分钟多次看差值：
- **盯紧 `Other` 分类**：在现代 **JDK 11 / 21 / 25** 中，`DirectByteBuffer`、`Unsafe.allocateMemory` 与 FFM `Arena` 内存都归入 **`Other`**（老 JDK 8 才记在 `Internal`）。例如某次差值输出 `Other (committed=240MB +128MB) (malloc=240MB +128MB #240 +128)`，一眼就能读出“这段时间多出 128 次 1MB 堆外分配且始终未释放”，基本实锤 Java/Netty 堆外泄漏。
- **对比 `NMT Total committed` 与容器 RSS**：如果 NMT 总量几乎没涨，容器 RSS 却一路飙升，说明内存漏在 JVM 管不到的 C 库里（例如 **JNI，Java 本地接口** 直接 `malloc` 或 glibc 内存碎片）。此时在 Linux JDK 21.0.8+ / 25 可直接用 `jcmd <pid> System.map` 查找未归属（info 列为 `-`）的内存段，避免在 Netty 代码里南辕北辙。

### 第三步：切 `ResourceLeakDetector`，直接抓出泄漏调用栈

实锤是 Netty 堆外泄漏后，请出内置的 **泄漏探测器（`ResourceLeakDetector`）**：它用弱引用盯住被抽样的 `ByteBuf`，一旦对象被 GC 回收时发现 `refCnt > 0`，立刻输出 `ERROR` 级别 `LEAK` 日志。

通过 `-Dio.netty.leakDetection.level=<级别>` 控制四档开关：

| 级别 | 采样率 | 记录调用栈 | 开销 | 推荐场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`DISABLED`** | 0% | 否 | 无 | 极限压测基线，线上不建议关 |
| **`SIMPLE`**（默认） | 约 1/128 | 否（只报有漏） | 极低 | **生产全量常驻兜底告警** |
| **`ADVANCED`** | 约 1/128 | **是**（默认 4 条） | 中等 | **单台生产灰度机**抓真实堆栈 |
| **`PARANOID`** | **100%** | **是** | **极高** | **测试/压测环境复现**，禁全量生产常开 |

把三步核心排查命令与启动参数浓缩成一份可直接套用的操作清单：

```bash
# 1. 核对进程物理内存 RSS（KB）与容器 cgroup v2 当前内存占用
ps -o pid,rss,vsz,cmd -p <pid>
cat /sys/fs/cgroup/memory.current

# 2. 单台灰度机开启 NMT(summary) 与 ADVANCED 级别堆栈追踪（测试环境可改 PARANOID）
java -Xms2g -Xmx2g -XX:MaxDirectMemorySize=1g \
  -XX:NativeMemoryTracking=summary \
  -Dio.netty.leakDetection.level=ADVANCED \
  -Dio.netty.leakDetection.targetRecords=16 \
  -jar gateway-app.jar

# 3. 流量跑稳预热后，打下 NMT 基准快照
jcmd <pid> VM.native_memory baseline

# 4. 间隔 5~10 分钟多次查差值，紧盯 Other 分类的 +MB 与 #次数 是否持续线性攀升
jcmd <pid> VM.native_memory summary.diff scale=MB
```

抓到日志后怎么快速定案？按从上到下三眼读法直接锁死真凶：
1. **首行定性**：出现 `LEAK: ByteBuf.release() was not called before it's garbage-collected.`，说明确实有被抽样追踪的缓冲区在 GC 回收时仍未归还。
2. **中段 `Recent access records` 倒序追凶**：记录按时间**从最新到最旧**排列，排最顶部的 `#1`（如果提前埋了 `touch()`，会直接印出 `Hint: 'SafePacketHandler.channelRead 入口'` 及精确行号）就是**最后摸过这块内存却忘了调用 `release()` 的案发代码**。如果日志提示有记录因超限被丢弃，把 `-Dio.netty.leakDetection.targetRecords` 从默认 `4` 调大到 `16` 或 `32` 即可还原完整流转链。
3. **底部 `Created at` 核对源头**：告诉你这块缓冲最初是在哪个解码器或分配点被借出来的，对照 `#1` 就能立刻理清中间少了哪一次配对释放。

---

## 三、两条低成本上线护栏

问题修完后，把这两条习惯写进 CI 流水线与监控面板，基本可以把堆外泄漏挡在生产门外：
1. **压测流水线强制开 `PARANOID`**：在集成测试与自动化压测的启动参数里固定加上 `-Dio.netty.leakDetection.level=PARANOID`，只要构建日志扫到 `LEAK:` 字样立刻判失败，把绝大多数漏释放拦截在提测阶段。
2. **容器内存留足“堆外安全垫”**：绝不把 `-Xmx` 顶满容器上限，显式设定 `-XX:MaxDirectMemorySize`（例如 4 GiB 容器配 `-Xmx2g -XX:MaxDirectMemorySize=1g`，余量留给元空间、线程栈与操作系统），并给 `PlatformDependent.usedDirectMemory()` 配连续 15 分钟单边上涨告警。

---

## 小结与下篇预告

一句话收束 Netty 堆外内存排障闭环：
1. **找根源**：`DirectByteBuf` 靠 `refCnt` 归还，牢记“最后消费方在 `try...finally` 调 `ReferenceCountUtil.release()`”，透传则移交责任不重复释放。
2. **走三步**：先看**容器 RSS + `PlatformDependent.usedDirectMemory()`** 定性；再用 **NMT `baseline`/`summary.diff`** 核对 `Other` 增量（排除 JNI 盲区）；最后用 **`ResourceLeakDetector`（灰度 `ADVANCED`/测试 `PARANOID`）+ `touch()`** 直取案发堆栈。

至此，**《JVM 与 Netty 调优系列》全 3 篇正式完结**——从分代 ZGC 控停顿、三层零拷贝提吞吐，到堆外泄漏排障兜底，构成了完整的线上高性能调优闭环。

> 👉 **新系列预告**：下一篇将开启全新连载 **《Java 核心集合与并发基石系列》第 1 篇：《Java 核心基石（一）：ArrayList 与 LinkedList 怎么选？从数组扩容到内存连续性讲透》**，用直观案例拆解为什么“中间插入就选 LinkedList”往往是教科书误区，欢迎继续追更！
