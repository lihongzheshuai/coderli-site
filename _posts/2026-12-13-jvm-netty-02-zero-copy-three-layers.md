---
layout: post
title: "JVM 与 Netty 调优（二）：彻底分清 Netty 三层零拷贝——DirectBuffer、CompositeByteBuf 与 sendfile"
date: 2026-12-13 16:00 +0800
author: onecoder
comments: true
slug: jvm-netty-02-zero-copy-three-layers
categories: ["Java技术研究", "JVM 与 Netty 调优系列"]
series: "JVM 与 Netty 调优系列"
series_order: 2
tags: ["Java", "Netty", "零拷贝", "网络编程", "高性能"]
description: "从高并发网关 CPU 飙红切入，用大白话分清 Netty 三层零拷贝：sendfile、DirectBuffer 与 CompositeByteBuf/slice 原理，附中文注释代码与避坑指南。"
---

上一篇用分代 ZGC 把堆内 GC 停顿压进了 1 毫秒，但在文件网关、推送服务或 RPC 代理里，你可能还会撞见另一种现象：**堆内存平稳、GC 日志正常，可流量一上来 CPU 立刻飙红，`sys`（内核态耗时）和内存带宽双双告急，吞吐怎么都上不去。**

一查火焰图，CPU 大把时间都耗在 `System.arraycopy` 和内核数据搬运上。很多人调优或面试时常说“Netty 用了零拷贝”，真落地却把 **DirectBuffer**、**CompositeByteBuf** 和 **sendfile** 搅成一团。

先记住一句话：**零拷贝（Zero-Copy）不是“字节一次都不搬”，而是“尽量不让 CPU 亲自把同一份数据来回倒腾”**。按生效层次划分，Netty 的零拷贝清晰分为三层，今天逐层讲清它们的因果与落地边界。

> 📚 **《JVM 与 Netty 调优系列》连载目录**
> - **第 1 篇**：[JVM 与 Netty 调优（一）：分代 ZGC 原理拆解——对比 G1GC 的停顿、内存与选型参数](/jvm-netty-01-generational-zgc-vs-g1-selection/)
> - **第 2 篇（本文）**：JVM 与 Netty 调优（二）：彻底分清 Netty 三层零拷贝——DirectBuffer、CompositeByteBuf 与 sendfile
> - **第 3 篇（预告）**：JVM 与 Netty 调优（三）：Netty 堆外内存（DirectByteBuf）泄漏线上排查全流程

<!--more-->

## 一、OS 内核层：`DefaultFileRegion` + `sendfile`，传文件绕开 JVM

**场景痛点**：网关把磁盘上的静态文件、导出报表或日志原样发给客户端。

**传统写法的卡点**：用 `FileInputStream.read()` 读进 `byte[]` 再 `Socket.write()` 写出去，数据要走 **4 次拷贝 + 4 次用户态/内核态切换**：
1. 磁盘 → **内核页缓存（Page Cache，操作系统缓存磁盘数据的内存区）**（硬件搬运）；
2. 内核页缓存 → **JVM 用户态缓冲区**（CPU 拷贝）；
3. JVM 用户态缓冲区 → **内核 Socket 缓冲区**（CPU 拷贝）；
4. Socket 缓冲区 → 网卡（硬件搬运）。

仔细想想多冤枉：**业务代码压根没改文件，却硬把几百 MB 数据从内核搬进 JVM 又原样搬回内核**，CPU 与内存带宽全被白烧。

**Netty 如何根治？** 使用 **`DefaultFileRegion`** 封装文件区间，底层走 JDK `FileChannel.transferTo()`，在 Linux 下触发 **`sendfile()`** 系统调用（Netty 4.2 原生 `io_uring` 传输则用内核 `splice`）。配合网卡 **SG-DMA（Scatter-Gather DMA，支持按地址清单直接从内存取数据发包的硬件，无需 CPU 搬砖）**，内核直接把页缓存地址交给网卡，**彻底绕开 JVM，CPU 拷贝次数降为 0，上下文切换减半为 2 次**。

下面这段精炼处理器代码展示了标准用法，并兜住一个高频线上坑——**明文与 HTTPS（TLS）分流**：

```java
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.DefaultFileRegion;
import io.netty.channel.FileRegion;
import io.netty.handler.ssl.SslHandler;
import io.netty.handler.stream.ChunkedFile;
import java.io.File;
import java.io.IOException;

public class ZeroCopyFileSender {

    // 发送本地大文件：按是否开启常规 TLS 自动选择 sendfile 零拷贝或流式分块发送
    public static void sendFile(ChannelHandlerContext ctx, File file) throws IOException {
        // 检查当前 Pipeline 是否包含 SslHandler（即是否走用户态 TLS 加密）
        if (ctx.pipeline().get(SslHandler.class) == null) {
            // 明文传输：DefaultFileRegion 底层走 sendfile()，数据全程不进 JVM 堆
            // Netty 会在引用计数归零时自动关闭底层文件句柄
            FileRegion region = new DefaultFileRegion(file, 0, file.length());
            ctx.writeAndFlush(region);
        } else {
            // 常规 TLS 必须在用户态对明文加密，sendfile 无法直接生效
            // 需配合 Pipeline 中的 ChunkedWriteHandler，按 8KB 分块读取加密并发送
            ctx.writeAndFlush(new ChunkedFile(file, 8192));
        }
    }
}
```

因果非常清晰：明文直传走 `DefaultFileRegion` 直通网卡；一旦链路挂了常规 `SslHandler`（未启用内核态 kTLS 时），加密必须在用户态完成，就必须退回 `ChunkedFile` 流式分块发送，既避开不兼容报错，又防止大文件一次性读爆内存。

---

## 二、JVM 交界层：`DirectBuffer`，砍掉“堆内↔堆外”隐形拷贝

如果不是发静态文件，而是动态生成的 JSON、Protobuf 或 RPC 报文，必须经过 JVM 业务处理，`sendfile` 用不上。为什么 Netty 默认仍坚持用 **堆外直接内存（DirectBuffer，JVM 堆之外由 OS 直接分配的内存）** 收发网络包？

**卡点藏在 GC 机制里**：操作系统做 Socket 读写时，要求缓冲区**内存地址固定不动**；可 JVM 堆里的 `byte[]` 随时可能被 GC 整理搬家（地址会变）。因此，如果你把堆内 `HeapByteBuf` 传给 JDK NIO Socket，JDK 底层**被迫先在堆外临时申请一块 DirectBuffer，把堆内数据拷过去，再交给操作系统**——每次网络收发都白挨 1 次“堆内 ↔ 堆外”隐形拷贝。

**Netty 如何根治？** Netty 默认内存分配器（4.1 默认池化 `PooledByteBufAllocator`，最新 4.2 稳定版默认切换为自适应池化 `AdaptiveByteBufAllocator`，若升级 4.2 想先沿用老策略可配 `-Dio.netty.allocator.type=pooled`）在网络读写时均默认优先分配 **`DirectByteBuf`**。它不受 GC 搬家影响、地址稳定，Socket 可直接对接，**干脆利落省掉这 1 次多余拷贝**，也减轻了年轻代回收压力。

用快递打个比方：`HeapByteBuf` 就像把包裹寄到随时会重排货架的仓库，快递员（OS）进不去，只能让仓管员（JVM）多跑一趟搬到门口临时暂存区（堆外）；而 `DirectByteBuf` 直接把包裹放在门口固定货位，快递员伸手就能取走。

> ⚠️ **权衡与伏笔**：堆外内存向 OS 申请与销毁的开销比堆内高，所以 Netty 必须池化复用；同时它不受 GC 自动兜底，受 `-XX:MaxDirectMemorySize` 上限约束并靠 **引用计数（`refCnt`）** 手动 `release()`——忘释放就会直接引发堆外泄漏，下一篇我们专讲线上排查全流程。

---

## 三、Netty 应用层：`CompositeByteBuf` 与 `slice`，只动指针不搬字节

数据进出网卡省下了拷贝，业务编解码里仍藏着大坑。写自定义协议最常见两件事：**发包时把固定协议头（Header）和业务体（Body）拼成一帧**；**收包拆粘包时把一大块缓冲区按长度切出子包**。若按老习惯 `new byte[]` 加 `System.arraycopy()` 来回复制，高并发下年轻代瞬间告警。

**Netty 的解法是应用层逻辑零拷贝（只操作引用与读写指针，不复制字节）**：
- **合体不拷贝——`CompositeByteBuf`（组合缓冲区）**：像一本“目录册”，只登记各块 `ByteBuf` 的引用与偏移，对外伪装成一块连续缓冲区；写出时底层配合 OS `writev`（聚集写）一次交给网卡。
- **拆包不拷贝——`slice()` / `retainedSlice()`**：从原缓冲区圈出 `[起点, 长度]` 作为新视图，**与原对象共享同一块底层内存**，仅独立维护读写指针。
- **包装不拷贝——`Unpooled.wrappedBuffer()`**：若业务手里已有现成的 `byte[]` 或 JDK `ByteBuffer`，直接包装成 `ByteBuf` 视图而不额外复制数组。

下面这段 30 余行验证代码，一次跑通“零拷贝拼包 + 零拷贝拆包”，用内存联动直接证实没有发生字节复制：

```java
import io.netty.buffer.ByteBuf;
import io.netty.buffer.ByteBufAllocator;
import io.netty.buffer.CompositeByteBuf;
import java.nio.charset.StandardCharsets;

public class AppLayerZeroCopyDemo {

    public static void main(String[] args) {
        ByteBufAllocator alloc = ByteBufAllocator.DEFAULT;
        // 1. 分配两块堆外 DirectBuffer，模拟协议头（4字节）与业务体
        ByteBuf header = alloc.directBuffer(4);
        header.writeBytes("HDR:".getBytes(StandardCharsets.UTF_8));
        ByteBuf body = alloc.directBuffer(16);
        body.writeBytes("order-10086".getBytes(StandardCharsets.UTF_8));

        // 2. 逻辑拼包：CompositeByteBuf 只保存引用清单，零字节拷贝
        CompositeByteBuf frame = alloc.compositeBuffer();
        // 【坑点1】必须传 true 推进 writerIndex，否则 readableBytes() 为 0 读不到数据
        // 注意：header/body 的释放权已移交 frame，释放 frame 时会一并回收它们
        frame.addComponents(true, header, body);
        System.out.println("拼包总长度: " + frame.readableBytes()); // 输出 15

        // 3. 逻辑拆包：切出业务体视图，与原缓冲区共享底层字节
        // 【坑点2】跨 Handler 传递须用 retainedSlice()（自动 refCnt+1）；普通 slice() 不加计数
        ByteBuf bodyView = frame.retainedSlice(4, 11);
        System.out.println("切出业务体: " + bodyView.toString(StandardCharsets.UTF_8)); // order-10086

        // 4. 闭环验证：改写视图首字节，原 body 同步改变，铁证共享内存无复制
        bodyView.setByte(0, 'O');
        System.out.println("改写后原 body: " + body.toString(StandardCharsets.UTF_8)); // Order-10086

        // 5. 成对释放：确保 frame 与视图的引用计数全部归零，杜绝堆外泄漏
        frame.release();
        bodyView.release();
    }
}
```

改了 `bodyView` 第 0 字节，原 `body` 同步变成 `"Order-10086"`，直观完成闭环。实操牢记两个高频坑：**`addComponents` 别漏第一个 `true`**；**跨 Handler/线程传递切片用 `retainedSlice()` 并成对 `release()`**。

---

## 四、一表分清三层零拷贝 + 选型底线

| 层次 | 核心组件 | 省掉哪次拷贝 | 典型场景 | 高频避坑点 |
| :--- | :--- | :--- | :--- | :--- |
| **OS 内核层** | `DefaultFileRegion`（`sendfile`） | 页缓存 ↔ 用户态 2 次 CPU 拷贝 | 大文件下载、日志直传 | 常规 `SslHandler` 下不生效，须降级 `ChunkedFile` |
| **JVM 交界层** | 池化 `DirectByteBuf` | JVM 堆内 ↔ 堆外 1 次拷贝 | 所有高频网络 I/O 缓冲 | 必须池化并严守 `release()`，防堆外泄漏 |
| **Netty 应用层** | `CompositeByteBuf`、`slice` | 业务拼包/拆包的数组拷贝 | 协议头尾拼接、粘包拆包 | 别漏 `addComponents(true, ...)`；忌塞过多碎块 |

补一条反直觉底线：**别往 `CompositeByteBuf` 里塞几十个几字节小碎片**。组件过多会让偏移寻址退化，开销反超直接拷贝合并（Netty 内部碎片过多时也会自动 `consolidate()` 合并）。通常拼 2–5 块中等缓冲区（如 Header + Body）收益最稳。

---

## 小结与下篇预告

一句话收束三层零拷贝的完整因果：
1. **传文件**：明文用 `DefaultFileRegion` 走 `sendfile` 绕开 JVM；开常规 TLS 主动降级 `ChunkedFile`。
2. **收发包**：默认池化 `DirectByteBuf` 地址稳定不怕 GC 搬家，砍掉堆内到堆外的隐形拷贝。
3. **拼拆包**：用 `CompositeByteBuf` 与 `retainedSlice()` 靠指针共享内存，零复制拼拆并成对管理 `refCnt`。

> 👉 **下篇预告**：为了零拷贝，Netty 重度依赖堆外 `DirectByteBuf`，可异常分支漏写一句 `release()`，线上就会出现“堆内存健康、容器却被 OOMKilled”的顽疾。下一篇 **《JVM 与 Netty 调优（三）：Netty 堆外内存（DirectByteBuf）泄漏线上排查全流程》**，带你从 `ResourceLeakDetector`、`NMT` 到堆栈定位跑通排查闭环！
