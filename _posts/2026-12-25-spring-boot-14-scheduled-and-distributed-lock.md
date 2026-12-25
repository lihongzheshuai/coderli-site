---
layout: post
title: "Spring Boot 由浅入深（十四）：@Scheduled 定时任务单线程阻塞陷阱与多实例防重入实战"
date: 2026-12-25 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-14-scheduled-and-distributed-lock
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 14
tags: ["Java", "Spring", "Spring Boot", "定时任务", "分布式锁"]
description: "基于 Spring Boot 4.2 拆解 @Scheduled 默认单线程卡死全站定时的根因，实战自定义 ThreadPoolTaskScheduler 隔离调度与 ShedLock 7 + Redis 防重入。"
---

上一篇用 `@Async` 管住了按需触发的异步耗时操作，可系统还有另一类后台活：每分钟关超时订单、凌晨对账、定时刷缓存。

贴个 `@Scheduled` 加 `@EnableScheduling` 就能跑，一上生产却常连踩两颗雷：**一个慢任务卡住，全站定时任务集体停摆；服务扩成 3 个副本，同一笔关单或发券被连跑 3 遍！** 本文基于 **Spring Boot 4.2（4.2.1 GA，Spring Framework 7.1、JDK 21+）**，讲透单线程阻塞根因、线程池隔离与 **ShedLock 7 + Redis** 多实例防重入。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1–5 篇**：[1 IoC与DI](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/) · [2 Bean注册](https://www.coderli.com/spring-boot-02-bean-registration-annotations/) · [3 构造器注入](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/) · [4 生命周期](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/) · [5 AOP代理](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6–10 篇**：[6 事务失效](https://www.coderli.com/spring-boot-06-transactional-pitfalls/) · [7 传播行为](https://www.coderli.com/spring-boot-07-transaction-propagation-practice/) · [8 自动装配](https://www.coderli.com/spring-boot-08-autoconfiguration-internals/) · [9 自定义Starter](https://www.coderli.com/spring-boot-09-custom-starter-hands-on/) · [10 MVC流程](https://www.coderli.com/spring-boot-10-spring-mvc-request-lifecycle/)
> - **第 11–13 篇**：[11 Filter/Interceptor/AOP](https://www.coderli.com/spring-boot-11-filter-interceptor-aop-order/) · [12 参数校验与全局异常](https://www.coderli.com/spring-boot-12-validation-and-global-exception/) · [13 @Async与线程池](https://www.coderli.com/spring-boot-13-async-and-threadpool/)
> - **第 14 篇（本文）**：@Scheduled 定时任务单线程阻塞陷阱与多实例防重入实战
> - **第 15 篇（预告）**：Spring Cache 整合 Redis 实战——@Cacheable 用法与缓存穿透/击穿/雪崩入门防线
> - **第 16 篇（预告）**：Spring Event 进程内事件驱动——用 ApplicationEventPublisher 优雅解耦核心主流程

<!--more-->

## 一、一个慢任务怎么拖死全站？默认单线程陷阱拆解

把 Spring Boot 默认的定时调度器想象成**公司唯一的跑腿员**：平时每分钟关一次超时订单、每 10 秒同步库存，游刃有余；某晚老板让他拉 5 分钟的对账报表，他回来前，其他所有到点任务只能排在门外干等。

问题根源就藏在默认自动装配里：

1. **默认仅 `1` 条调度线程**：未开虚拟线程时，Boot 4.2 的 `TaskSchedulingAutoConfiguration` 默认装配 `ThreadPoolTaskScheduler`（**任务调度器**：底层封装 JDK `ScheduledThreadPoolExecutor`），默认线程数只有 **`1`**（`spring.task.scheduling.pool.size=1`）。全项目所有 `@Scheduled` 方法挤在同一条 `scheduling-1` 线程里串行排队，任意慢 SQL 或外调超时都会拖垮全站定时任务。
2. **厘清 `fixedRate` 的常见误解**：`fixedDelay` 是“上次结束再隔 N 毫秒”，`fixedRate` 是“按固定周期排点”。即便调大线程池，**同一个 `@Scheduled` 方法在单机内也不会跟自己并发重叠**（须等上次结束才开下次，除非叠加 `@Async`）；扩容真正解决的是**任务 A 与任务 B 互不阻塞**。
3. **Boot 4.2 + JDK 21+ 虚拟线程补充**：开启 `spring.threads.virtual.enabled=true` 后，Boot 4.2 自动切换 `SimpleAsyncTaskScheduler`（为每次调度派发独立虚拟线程），天然不堵单线程；但官方提示此时 **`spring.task.scheduling.pool.size` 会被忽略**，IO 密集任务须配 `spring.task.scheduling.simple.concurrency-limit` 限流防压垮数据库。

---

## 二、自定义 `ThreadPoolTaskScheduler`：轻重隔离与优雅停机

若全站都是几十毫秒轻任务，在 `application.yml` 配 `spring.task.scheduling.pool.size: 4`、`thread-name-prefix: "biz-sched-"` 与 `shutdown.await-termination: true` 即可摆脱单线程。

但业务常并存“每分钟准点关单的轻任务”与“跑几分钟的对账重任务”，共池仍会被重任务撞车占满。借助 **Spring Framework 6.1+ / 7.1 `@Scheduled(scheduler = ...)` 属性**，按业务域拆出两个 `ThreadPoolTaskScheduler`，并补齐统一异常拦截（`ErrorHandler`）与优雅停机：

```java
import org.slf4j.*;
import org.springframework.context.annotation.*;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
@Configuration
@EnableScheduling // 1. 开启定时任务总开关，扫描注册 @Scheduled 方法
public class SchedulingConfig {
    private static final Logger log = LoggerFactory.getLogger(SchedulingConfig.class);
    @Primary // 2. 设为默认调度器：未指定 scheduler 属性的轻任务自动走本池
    @Bean("taskScheduler")
    public ThreadPoolTaskScheduler taskScheduler() {
        return buildScheduler("biz-sched-", 4, 30); // 4 线程跑轻任务，停机最多等 30 秒
    }
    @Bean("reportTaskScheduler") // 3. 重型离线任务专用池：与轻任务隔离，互不拖累
    public ThreadPoolTaskScheduler reportTaskScheduler() {
        return buildScheduler("report-sched-", 2, 60); // 限流 2 线程，停机最多等 60 秒
    }
    // 4. 统一工厂：补齐异常捕获与优雅停机，防止报错失联或发版重启强杀在途任务
    private ThreadPoolTaskScheduler buildScheduler(String prefix, int poolSize, int awaitSec) {
        ThreadPoolTaskScheduler s = new ThreadPoolTaskScheduler();
        s.setPoolSize(poolSize); // 设置并行线程数，不同定时任务互不排队
        s.setThreadNamePrefix(prefix); // 日志线程名前缀，排障一眼看清来源池
        s.setWaitForTasksToCompleteOnShutdown(true); // 停机等待已运行任务收尾
        s.setAwaitTerminationSeconds(awaitSec); // 最长等待秒数，避免进程无法退出
        s.setRemoveOnCancelPolicy(true); // 任务取消后及时移出队列防内存堆积
        s.setErrorHandler(ex -> log.error("定时任务异常 thread={}",
                Thread.currentThread().getName(), ex)); // 统一兜底未捕获异常，便于接入告警
        return s;
    }
}
```

配置落地后，哪怕凌晨对账占满 `report-sched-1/2`，每分钟关单仍在 `biz-sched-1~4` 准点推进，发版重启也不会拦腰斩断半截任务。

---

## 三、多副本部署怎么防跑多次？ShedLock 7 + Redis 实战

单机不卡了，可生产至少部署 2–3 个副本（如 K8s 多 Pod）。各副本内存与定时器互不知情——凌晨 2 点整，3 个实例同时醒来跑同一段发券或对账逻辑，轻则重复推送，重则账目翻倍！

手写 Redis `SETNX` 锁容易漏设 TTL 引发死锁，还会污染业务代码。Spring 生态最轻量的解法是引入 **ShedLock（定时任务分布式互斥锁：多节点到点去公共存储抢同一把锁，谁抢到谁跑，其余节点直接跳过不排队）**。

引入适配 Spring Boot 4.2 / Spring Framework 7.1 的 **ShedLock 7.x**（如 `7.13.0`）依赖：`net.javacrumbs.shedlock:shedlock-spring` 与 `net.javacrumbs.shedlock:shedlock-provider-redis-spring`（无 Redis 可换 `shedlock-provider-jdbc-template` 用数据库表做锁）。配置与任务闭环如下（工程中按类分文件）：

```java
import net.javacrumbs.shedlock.core.*;
import net.javacrumbs.shedlock.provider.redis.spring.RedisLockProvider;
import net.javacrumbs.shedlock.spring.annotation.*;
import org.slf4j.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
@Configuration
@EnableSchedulerLock(defaultLockAtMostFor = "PT5M") // 1. 开锁总开关，兜底最长锁 5 分钟
public class ShedLockConfig {
    @Bean // 2. 接入 Redis 锁：带环境名隔离 Key（job-lock:<env>:<lockName>）
    public LockProvider lockProvider(RedisConnectionFactory factory,
            @Value("${spring.profiles.active:default}") String env) {
        return new RedisLockProvider(factory, env); // 底层 Redis SET NX PX 原子抢锁并自动过期
    }
}
@Component
public class OrderScheduledJobs {
    private static final Logger log = LoggerFactory.getLogger(OrderScheduledJobs.class);
    // 3. 轻任务走默认 taskScheduler；6 位 Cron（秒 分 时 日 月 周）每分钟整点触发
    @Scheduled(cron = "0 * * * * *")
    @SchedulerLock(name = "closeTimeoutOrders", lockAtMostFor = "PT50S", lockAtLeastFor = "PT15S")
    public void closeTimeoutOrders() {
        LockAssert.assertLocked(); // 4. 防御断言：若漏开 @EnableSchedulerLock 立刻抛错暴露
        log.info("【关单】抢锁成功执行 thread={}", Thread.currentThread().getName());
        // 核心写库仍须幂等：UPDATE orders SET status='CLOSED' WHERE status='UNPAID' AND ...
    }
    // 5. 重任务路由至 reportTaskScheduler，彻底避免阻塞每分钟关单
    @Scheduled(cron = "0 0 2 * * *", scheduler = "reportTaskScheduler")
    @SchedulerLock(name = "dailyReconcileReport", lockAtMostFor = "PT15M", lockAtLeastFor = "PT2M")
    public void dailyReconcileReport() {
        LockAssert.assertLocked(); // 确认持有互斥锁后再执行对账
        log.info("【对账】独立池执行中 thread={}", Thread.currentThread().getName());
    }
}
```

**实测闭环**：本机不同端口起 2 个副本连同一 Redis。整点到达时，Redis 仅写入带 TTL 的 `job-lock:default:closeTimeoutOrders` 键，**只有抢到锁的 1 号实例**在 `biz-sched-1` 打出日志，2 号实例静默跳过；即便 `report-sched-1` 正在跑 3 分钟对账，每分钟关单依旧准点推进。

吃透 ShedLock 牢记两个时长参数（支持 ISO-8601 如 `PT50S` 或简写 `50s`）：

- **`lockAtMostFor`（最长持锁兜底）**：节点中途宕机来不及解锁时，Redis 到点自动释放防死锁。**必须严格大于任务正常最大耗时**，否则任务未完锁先过期，其他节点会并发撞入。
- **`lockAtLeastFor`（最短持锁窗口）**：若任务 80ms 跑完就解锁，另一节点时钟恰慢 2 秒，醒来见锁空便会补跑一遍；设 `15s` 最短持锁窗即可彻底屏蔽时钟微小偏差。

---

## 四、生产落地 3 个高频避坑清单

| 翻车现场 | 真正原因 | 正确做法 |
| :--- | :--- | :--- |
| **锁提前过期致并发重入** | 偶发慢 SQL 令耗时超 `lockAtMostFor`，锁自动释放后他机接棒 | 按 P99 耗时留冗余设 `lockAtMostFor`，靠状态机/唯一键做**业务幂等（重复执行结果不变）**兜底 |
| **拿 ShedLock 当调度中心** | ShedLock 仅做“多节点互斥抢锁”，无页面改 Cron、数据分片与失败重试 | 轻中型定时用 `@Scheduled + ShedLock`；超长耗时、动态改期或分片上 **XXL-JOB / PowerJob / K8s CronJob** |
| **Cron 时区错位或报错失联** | 容器默认 UTC 时区让凌晨 2 点变上午 10 点；异常仅落日志无人盯盘 | 显式写 `@Scheduled(cron = "0 0 2 * * *", zone = "Asia/Shanghai")`，并在 `ErrorHandler` 接入告警 |

---

## 小结与下篇预告

1. **防全站阻塞**：Boot 4.2 非虚拟线程默认仅 `1` 条调度线程，按轻重拆分 `ThreadPoolTaskScheduler` 并配 `@Scheduled(scheduler = "...")`、优雅停机与 `ErrorHandler`（虚拟线程改用 `concurrency-limit` 限流）。
2. **防多副本重入**：接入 **ShedLock 7 + Redis**，用 `lockAtMostFor` 防宕机死锁、`lockAtLeastFor` 消弭时钟偏差，坚持加 `LockAssert.assertLocked()` 防漏配。
3. **守住最终防线**：分布式锁只保“尽量跑一次”，资金、关单、发券等核心写操作必加数据库幂等兜底；复杂分片与重放上专业调度平台。

> 👉 **下篇预告**：定时刷数据能兜底，高并发读请求一股脑砸向数据库怎么办？下一篇 **《Spring Boot 由浅入深（十五）：Spring Cache 整合 Redis 实战——@Cacheable 用法与缓存穿透/击穿/雪崩入门防线》**，带你搭出稳健缓存防线！
