---
layout: post
title: "Spring Boot 由浅入深（十三）：@Async 异步执行为什么有时变成同步甚至 OOM？自定义线程池实战"
date: 2026-12-24 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-13-async-and-threadpool
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 13
tags: ["Java", "Spring", "Spring Boot", "异步编程", "线程池"]
description: "基于 Spring Boot 4.2 拆解 @Async 退化为同步与默认配置引发 OOM 的根因，手把手实现有界 ThreadPoolTaskExecutor、异常兜底与 MDC 日志透传。"
---

上一篇把同步接口写得清爽利落，但业务总有耗时操作：下单落库只需 30ms，顺手发短信、发邮件却要 1.5 秒。串行硬等既拖慢响应，又占满 Tomcat 线程。

顺手贴上 `@Async` 就上线，常见两大惨案：**要么悄悄退化成同步，要么高并发跑出 OOM（内存溢出）**。本文基于 **Spring Boot 4.2（4.2.1 GA，Spring Framework 7.1、JDK 21+）**，一次性讲透 `@Async` 失效陷阱、默认线程池隐患与生产级自定义方案。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇**：[为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/)
> - **第 4 篇**：[一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/)
> - **第 5 篇**：[Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6 篇**：[为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解](https://www.coderli.com/spring-boot-06-transactional-pitfalls/)
> - **第 7 篇**：[事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？](https://www.coderli.com/spring-boot-07-transaction-propagation-practice/)
> - **第 8 篇**：[@SpringBootApplication 自动装配原理——为什么加一个 Starter 就能零配置跑起来？](https://www.coderli.com/spring-boot-08-autoconfiguration-internals/)
> - **第 9 篇**：[手写一个最小自定义 Spring Boot Starter——把团队公共能力做成开箱即用依赖](https://www.coderli.com/spring-boot-09-custom-starter-hands-on/)
> - **第 10 篇**：[一次 HTTP 请求在 Spring MVC 里经历了什么？DispatcherServlet 全流程拆解](https://www.coderli.com/spring-boot-10-spring-mvc-request-lifecycle/)
> - **第 11 篇**：[Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界](https://www.coderli.com/spring-boot-11-filter-interceptor-aop-order/)
> - **第 12 篇**：[优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装](https://www.coderli.com/spring-boot-12-validation-and-global-exception/)
> - **第 13 篇（本文）**：@Async 异步执行为什么有时变成同步甚至 OOM？自定义线程池实战
> - **第 14 篇（预告）**：@Scheduled 定时任务单线程阻塞陷阱与多实例防重入实战
> - **第 15 篇（预告）**：Spring Cache 整合 Redis 实战——@Cacheable 用法与缓存穿透/击穿/雪崩入门防线

<!--more-->

## 一、为什么贴了 `@Async`，却悄悄退化成同步？

把 `@Async` 想成外卖接单员：前台收单放你走，后厨线程慢慢做；跳过前台直接进厨房，自然变回同步死等。与第 5 篇 AOP、第 6 篇 `@Transactional` 同源，**`@Async` 底层靠 Spring 动态代理（在目标 Bean 外包一层“代跑腿”拦截并投递线程池）**，绕过代理即静默失效：

1. **漏加 `@EnableAsync`**：没在启动类或配置类开总开关，`AsyncAnnotationBeanPostProcessor` 不织入拦截器，`@Async` 形同注释。
2. **同类自调用（最高频）**：在 `OrderService` 里 `this.sendSms()` 调的是原始对象而非代理，仍在当前 HTTP 线程同步执行。**解法：拆进独立 Bean（如 `NotifyService`）再注入调用。**
3. **签名或归属不合规**：方法须为 `public`（`private`、`static`、`final` 无法代理），类须是 Spring Bean，返回值仅支持 `void`、`Future<T>` 或 `CompletableFuture<T>`。

---

## 二、默认配置为什么会 OOM？两条路径一次讲清

不配线程池裸奔 `@Async`，潜伏着**两条截然不同的 OOM 路径**：

1. **回退 `SimpleAsyncTaskExecutor`（建线程过多 OOM）**：脱离自动装配，或在 Boot 里定义了其它 `Executor` Bean 却非 `AsyncConfigurer` 且未命名 `taskExecutor` 时，`@Async` 会回退到 `SimpleAsyncTaskExecutor`。它**默认不复用线程、每任务新建一条平台线程且无上限**，高并发瞬间建出数千线程，触发 `OutOfMemoryError: unable to create native thread`。
2. **Boot 默认 `applicationTaskExecutor`（无界队列堆 OOM）**：未开虚拟线程时，Boot 4.2 的 `TaskExecutionAutoConfiguration` 默认装配 `ThreadPoolTaskExecutor`，参数却是 **`corePoolSize=8`、`maxPoolSize=Integer.MAX_VALUE`、`queueCapacity=Integer.MAX_VALUE`（无界队列）**！超 8 并发的任务全塞队列、永不扩容；下游一慢，任务对象堆满 JVM 堆，引发 **Heap OOM**。
3. **Boot 4.2 + JDK 21+ 虚拟线程补充**：开启 `spring.threads.virtual.enabled=true` 后，Boot 4.2 自动切为虚拟线程版 `SimpleAsyncTaskExecutor`（不耗光系统线程栈，适配高并发 IO 阻塞）；但仍须控制下游并发防打垮数据库，CPU 密集任务依旧推荐有界平台池。

---

## 三、生产级自定义线程池：有界防爆、异常兜底与 MDC 透传

生产落地抓牢三件事：**有界队列 + `CallerRunsPolicy` 反压 + 优雅停机**；**`AsyncUncaughtExceptionHandler`** 兜底 `void` 异步方法静默丢失的异常；**`TaskDecorator`（任务装饰器）**在提交瞬间快照第 11 篇的 SLF4J **MDC（基于 `ThreadLocal`，跨线程即丢失）**并在 `finally` 还原防复用串号（用 Boot 4.2 自动池并引入 Micrometer `context-propagation` 时，也可设 `spring.task.execution.propagate-context=true` 零侵入透传）。

先看完整的生产级异步配置类 `AsyncConfig`：

```java
import java.util.*;
import java.util.concurrent.*;
import org.slf4j.*;
import org.springframework.aop.interceptor.AsyncUncaughtExceptionHandler;
import org.springframework.context.annotation.*;
import org.springframework.core.task.TaskDecorator;
import org.springframework.scheduling.annotation.*;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
@Configuration
@EnableAsync // 1. 必须开启异步总开关，否则 @Async 静默退化为同步
public class AsyncConfig implements AsyncConfigurer {
    private static final Logger log = LoggerFactory.getLogger(AsyncConfig.class);

    @Bean("notifyExecutor") // 2. 容器托管有界池：自动初始化且支持停机优雅销毁
    public ThreadPoolTaskExecutor notifyExecutor() {
        ThreadPoolTaskExecutor pool = new ThreadPoolTaskExecutor();
        pool.setCorePoolSize(8); pool.setMaxPoolSize(16); // 核心 8 线程，高峰扩至 16
        pool.setQueueCapacity(200); pool.setKeepAliveSeconds(60); // 有界队列防堆 OOM；空闲 60 秒回收
        pool.setThreadNamePrefix("notify-async-"); // 明确前缀，日志一眼定位归属
        pool.setRejectedExecutionHandler(new ThreadPoolExecutor.CallerRunsPolicy()); // 满载反压降速
        pool.setTaskDecorator(mdcTaskDecorator()); // 透传主线程 MDC（traceId）
        pool.setWaitForTasksToCompleteOnShutdown(true); pool.setAwaitTerminationSeconds(30); // 优雅停机等 30 秒
        return pool;
    }
    @Override // 3. 设为默认池，业务仍可用 @Async("notifyExecutor") 显式隔离
    public Executor getAsyncExecutor() { return notifyExecutor(); }
    @Override // 4. 兜底 void 异步未捕获异常，防止报错悄无声息丢失
    public AsyncUncaughtExceptionHandler getAsyncUncaughtExceptionHandler() {
        return (ex, m, p) -> log.error("异步失败 method={} params={}", m.getName(), Arrays.toString(p), ex);
    }
    // 5. MDC 透传装饰器：提交快照主线程上下文，finally 还原防线程复用串号
    private TaskDecorator mdcTaskDecorator() {
        return task -> {
            Map<String, String> caller = MDC.getCopyOfContextMap(); // 主线程拍快照
            return () -> {
                Map<String, String> prev = MDC.getCopyOfContextMap(); // 暂存子线程原值
                try { if (caller != null) MDC.setContextMap(caller); else MDC.clear(); task.run(); }
                finally { if (prev != null) MDC.setContextMap(prev); else MDC.clear(); }
            };
        };
    }
}
```

再把异步通知拆成独立 Bean `NotifyService`，由 `OrderService` 跨 Bean 调用验证闭环（工程中按类分文件）：

```java
import java.util.concurrent.CompletableFuture;
import org.slf4j.*;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

@Service // 独立 Bean，杜绝同类 this 自调用绕过代理
public class NotifyService {
    private static final Logger log = LoggerFactory.getLogger(NotifyService.class);

    @Async("notifyExecutor") // 场景 1：void 发完即走，异常由全局异常处理器兜底
    public void sendSmsAsync(String orderNo) {
        log.info("[{}] 异步发短信 order={} thread={}", MDC.get("traceId"), orderNo, Thread.currentThread().getName());
        if ("ERR".equals(orderNo)) throw new IllegalStateException("短信通道超时");
    }
    @Async("notifyExecutor") // 场景 2：需感知结果，返回 CompletableFuture
    public CompletableFuture<Boolean> sendEmailAsync(String orderNo) {
        log.info("[{}] 异步发邮件 order={} thread={}", MDC.get("traceId"), orderNo, Thread.currentThread().getName());
        return CompletableFuture.completedFuture(true);
    }
}
@Service // 主流程注入代理对象触发异步
public class OrderService {
    private static final Logger log = LoggerFactory.getLogger(OrderService.class);
    private final NotifyService notifyService;
    public OrderService(NotifyService notifyService) { this.notifyService = notifyService; }

    public String createOrder(String orderNo) {
        log.info("[{}] 落库完成 order={} thread={}", MDC.get("traceId"), orderNo, Thread.currentThread().getName());
        notifyService.sendSmsAsync(orderNo); // 立刻返回，不阻塞 HTTP 线程
        notifyService.sendEmailAsync(orderNo).exceptionally(ex -> { log.error("邮件失败", ex); return false; });
        return "下单成功：" + orderNo;
    }
}
```

**实测闭环**：带 `traceId=req-9527` 调 `createOrder("ORD-101")`，`http-nio-8080-exec-1` 落库后即刻返回；两条通知在 `notify-async-1/2` 执行且保留 `[req-9527]`；传 `"ERR"` 时，全局 `AsyncUncaughtExceptionHandler` 立刻记下 `ERROR` 堆栈。

---

## 四、线上落地 3 个高频避坑清单

| 翻车现场 | 真正原因 | 正确做法 |
| :--- | :--- | :--- |
| **自定义池后 MVC 异步缺 Bean** | 自定义 `Executor` 会让 Boot 自动装配的 `applicationTaskExecutor` 退让 | 配 `spring.task.execution.mode=force` 或保留同名 `AsyncTaskExecutor` |
| **慢任务拖垮全局异步通知** | 导出报表与发短信挤在同池，慢任务塞满队列引发连环阻塞 | 按业务域拆分独立池（`notifyExecutor`、`exportExecutor`）并以 `@Async("池名")` 隔离 |
| **异步里事务或请求丢失** | 新线程不继承主线程 `@Transactional` 与 `HttpServletRequest` | 只传纯数据（订单号、手机号等），异步落库需在子方法内独立开事务 |

---

## 小结与下篇预告

1. **防变同步**：`@Async` 靠动态代理，牢记开 `@EnableAsync`、拆独立 Bean 防自调用、方法保持 `public`。
2. **防默认 OOM**：避开兜底 `SimpleAsyncTaskExecutor` 建线程爆炸与 Boot 无界队列堆 OOM，配齐有界池、反压与优雅停机（JDK 21+ IO 密集可评估虚拟线程并控并发）。
3. **补观测闭环**：`void` 配 `AsyncUncaughtExceptionHandler`，有结果用 `CompletableFuture`，靠 `TaskDecorator`（或 Boot 4.2 `propagate-context=true`）透传并还原 MDC。

> 👉 **下篇预告**：按需异步管住了，每天定时跑的对账、关单任务呢？为何贴了 `@Scheduled` 后多个定时任务互相卡死、多实例还会重复执行？下一篇 **《Spring Boot 由浅入深（十四）：@Scheduled 定时任务单线程阻塞陷阱与多实例防重入实战》**，带你逐一化解！
