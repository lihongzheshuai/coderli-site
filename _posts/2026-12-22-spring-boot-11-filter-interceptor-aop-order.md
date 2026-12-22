---
layout: post
title: "Spring Boot 由浅入深（十一）：Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界"
date: 2026-12-22 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-11-filter-interceptor-aop-order
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 11
tags: ["Java", "Spring", "Spring Boot", "Filter", "Interceptor", "AOP"]
description: "基于 Spring Boot 4.2 用同心圆调用链讲透 Servlet Filter、MVC Interceptor 与 Spring AOP 的执行顺序、上下文差异及 Spring 7 新规范，附认证、日志与幂等选型决策表。"
---

开发业务接口时，常要叠加三类横切需求：给全站请求打上 `Trace-Id`、校验接口上的 `@RequireLogin` 注解、按请求体订单号防重提交（幂等）。若图省事混写在同一层，很快就会踩坑：在 Filter 里读完请求流，Controller 的 `@RequestBody` 直接报错；把 `Trace-Id` 写进 AOP，遇到 `404` 或安全拦截时日志压根没打上；想在 Interceptor 里拿反序列化后的 DTO，却发现 JSON 此时还没解析。

根源在于：**Filter、Interceptor 与 AOP 处于请求链路的不同圈层，执行先后与可见上下文截然不同。** 本文基于最新稳定版 **Spring Boot 4.2（Spring Framework 7.1、JDK 21+）**，用同心圆模型一次理清三者顺序与职责边界。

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
> - **第 11 篇（本文）**：Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界
> - **第 12 篇（预告）**：优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装
> - **第 13 篇（预告）**：@Async 异步执行为什么有时变成同步甚至 OOM？自定义线程池实战

<!--more-->

## 一、同心圆调用链：三者到底谁先执行？

把 HTTP 请求比作**访客进写字楼签合同**：**Filter** 是大楼门禁，进出必过；**Interceptor** 是公司前台，路由到接口后才核验；**AOP** 是会议室法务，等 JSON 译成 Java 对象、踏进业务方法前才审查内容。三者呈**先进后出**的同心圆包裹：

```text
// HTTP 请求穿越 Filter -> Interceptor -> AOP 的同心圆顺序
HTTP 请求 ──► Tomcat (Servlet 容器)
 └─► [1] Filter.doFilter() 前置          // 最外层：原始流、Trace-Id
      └─► DispatcherServlet.doDispatch()
           └─► [2] Interceptor.preHandle()  // MVC 层：已匹配 HandlerMethod
                └─► ArgumentResolver + Jackson 3 解析 JSON 为 DTO
                     └─► [3] AOP @Around 前置  // 代理层：直读 Java 入参
                          └─► ★ 执行 Controller / Service 方法 ★
                     └─► [4] AOP @Around 后置  // 拿返回值或最先捕获异常
                └─► HttpMessageConverter 写回 JSON（@RestController）
                └─► [5] Interceptor.postHandle() // 正常返回执行；异常跳过
           └─► 异常解析器兜底 & [6] Interceptor.afterCompletion()
 └─► [7] Filter.doFilter() 后置          // 最晚退出：记耗时、清 MDC
```

盯紧两个分支：`preHandle()` 返回 `false` 会当场短路，跳过 JSON 解析与 AOP；业务抛异常时 **AOP 最先捕获**，`postHandle()` 跳过，但 `afterCompletion()` 与 Filter 的 `finally` 仍会兜底清理。

---

## 二、上下文边界对比与 Boot 4.2 新规范

三者并非上下级，而是各自“能看到什么”决定了最佳分工：

| 对比维度 | Servlet Filter | MVC Interceptor | Spring AOP |
| :--- | :--- | :--- | :--- |
| **所属层级** | Servlet 容器（Tomcat） | Spring MVC（`DispatcherServlet` 内） | Spring IoC 容器（动态代理） |
| **生效范围** | 所有 HTTP（含静态资源/404） | 仅进入 MVC 路由的请求 | 任意 Spring Bean（含定时任务/MQ） |
| **核心上下文** | 原始 `Request`/`Response` 流 | `Request` + **`HandlerMethod`（注解）** | **已解析 Java 形参、返回值、目标对象** |
| **改写原始流** | 可以（包装请求/响应流） | 不能替换底层 Request 对象 | 不能直接碰底层字节流 |

**Spring Boot 4.2 / Spring Framework 7.1 时效提醒**：
- **Filter**：严格用 `jakarta.servlet.*`（旧版 `javax.servlet.*` 已淘汰）；推荐继承 **`OncePerRequestFilter`** 防止转发/错误派发重复执行，并用 Boot 3.5+ 新增的 **`@FilterRegistration`** 声明路径与顺序。
- **Interceptor**：Spring Framework 7 全面切向标准 **`org.jspecify.annotations.Nullable`**（替代已弃用的 `org.springframework.lang.Nullable`）。
- **AOP**：Boot 4.x BOM 已移除旧版 `spring-boot-starter-aop`（仅作 3.x 迁移对照），写 `@Aspect` 必须改引 **`spring-boot-starter-aspectj`**。

---

## 三、代码走通闭环：三层分工实战

下面两段代码（工程中按类分文件）演示三层协作：**Filter 管全局 Trace-Id、Interceptor 验 `@RequireLogin`、AOP 读 DTO 做幂等**。

### 1. Filter（全局链路）与 Interceptor（方法注解鉴权）

```java
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.util.UUID;
import org.jspecify.annotations.Nullable; // Spring 7 标准空安全注解
import org.slf4j.MDC;
import org.springframework.boot.web.servlet.FilterRegistration;
import org.springframework.context.annotation.*;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.*;

// 1. Filter：不贴 @Component，统一交由 @FilterRegistration 注册防重复执行
public class TraceIdFilter extends OncePerRequestFilter {
    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse resp, FilterChain chain)
            throws ServletException, IOException {
        String tid = UUID.randomUUID().toString().substring(0, 8);
        MDC.put("traceId", tid);           // [1] 绑定日志链路号
        resp.setHeader("X-Trace-Id", tid); // 响应写出前提前写入 Header
        try { chain.doFilter(req, resp); } // 放行进入 DispatcherServlet
        finally { MDC.clear(); }           // [7] 退出必清理，防线程池串号
    }
}
// 2. Interceptor：识别 HandlerMethod 注解，缺令牌直接短路
public class AuthInterceptor implements HandlerInterceptor {
    @Override
    public boolean preHandle(HttpServletRequest req, HttpServletResponse resp, Object handler) {
        if (handler instanceof HandlerMethod hm && hm.hasMethodAnnotation(RequireLogin.class)
                && req.getHeader("Authorization") == null) {
            resp.setStatus(HttpServletResponse.SC_UNAUTHORIZED); // [2] 返回 401
            return false;
        }
        return true; // 放行进入参数解析与 AOP
    }
    @Override public void afterCompletion(HttpServletRequest r, HttpServletResponse p, Object h, @Nullable Exception ex) { /* [6] 兜底清理 */ }
}
// 3. Boot 4.2 声明式注册 Filter 与 Interceptor
@Configuration(proxyBeanMethods = false)
public class WebPipelineConfig implements WebMvcConfigurer {
    @Bean @FilterRegistration(urlPatterns = "/api/*", order = 1)
    public TraceIdFilter traceIdFilter() { return new TraceIdFilter(); }
    @Override public void addInterceptors(InterceptorRegistry r) { r.addInterceptor(new AuthInterceptor()).addPathPatterns("/api/**"); }
}
```

### 2. AOP 切面（直读 DTO 做防重提交）

请求通过鉴权并由 Jackson 3 解析成 `CreateOrderReq` 后，AOP 直读 `req.orderNo()` 拦截重复下单：

```java
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.*;
import org.springframework.stereotype.Component;

// Boot 4.x 需引 spring-boot-starter-aspectj（旧版 spring-boot-starter-aop 已移除）
@Aspect
@Component
public class IdempotentAspect {
    // 演示用内存集合，生产环境请替换为 Redis SET NX + 过期时间
    private final Set<String> seenKeys = ConcurrentHashMap.newKeySet();

    @Around("@annotation(Idempotent)") // 仅拦截标注了 @Idempotent 的业务方法
    public Object checkDuplicate(ProceedingJoinPoint pjp) throws Throwable {
        for (Object arg : pjp.getArgs()) { // [3] 直接拿到已解析的强类型业务入参
            if (arg instanceof CreateOrderReq req && !seenKeys.add(req.orderNo())) {
                throw new IllegalStateException("请勿重复提交订单：" + req.orderNo());
            }
        }
        return pjp.proceed(); // [4] 放行执行目标方法，[5] 返回后可记录结果
    }
}
```

带令牌调用 `POST /api/orders`（`{"orderNo":"ORD-001","sku":"BOOK"}`），执行轨迹严格遵循 `[1] Filter 进 → [2] Interceptor preHandle → [3] AOP 校验 → [4] Controller → [5] AOP 出 → [6] Interceptor afterCompletion → [7] Filter 出`；短时间重复提交同单号会在第 3 步被 AOP 精准挡下。

---

## 四、选型决策表与 3 个高频避坑点

| 典型场景 | 最佳落点 | 核心原因 |
| :--- | :--- | :--- |
| **Trace-Id、编码、CORS、Gzip、防 XSS 流包装** | **Filter** | 覆盖全部请求（含 404），唯一能包装替换原始流 |
| **标准安全认证与 RBAC 鉴权** | **Spring Security（`SecurityFilterChain`）** | 本质是最外层 Filter 链（旧版 `WebSecurityConfigurerAdapter` 已淘汰） |
| **轻量接口登录态、多租户、按注解放行** | **Interceptor** | 可读 `HandlerMethod` 注解，也能注入 Spring Service |
| **防重幂等、业务审计、参数脱敏、方法级缓存** | **AOP** | 直读强类型 Java 参数与返回值，且 Service/MQ 可复用 |

**3 个线上避坑提醒**：
1. **Filter 防重复注册**：切忌既贴 `@Component` 又配 `FilterRegistrationBean`；挂进 `SecurityFilterChain` 的自定义 Filter 需加 `@FilterRegistration(enabled = false)` 关闭自动注册。
2. **别在 `postHandle()` 改响应头**：`@RestController` 的 JSON 在 `HandlerAdapter` 阶段已写出提交，进 `postHandle()` 再 `setHeader` 常静默失效，应放 Filter 前置或 `ResponseBodyAdvice`。
3. **警惕 Boot 4 依赖与代理限制**：`@Aspect` 改引 `spring-boot-starter-aspectj`；同类 `this.foo()` 自调用不走代理、不触发 AOP（见第 5 篇）。

---

## 小结与下篇预告

1. **顺序记洋葱**：Filter 最外层兜底，Interceptor 紧跟 `DispatcherServlet` 路由，JSON 解析完成后才进 AOP 与目标方法，返回时逆序退出。
2. **选型看视野**：原始流与全站拦截选 **Filter**，看接口注解选 **Interceptor**，读强类型 DTO 或非 Web 复用选 **AOP**。
3. **紧跟 Boot 4.2**：用好 `jakarta.servlet.*`、`OncePerRequestFilter` + `@FilterRegistration`、JSpecify `@Nullable` 与 `spring-boot-starter-aspectj`。

> 👉 **下篇预告**：请求穿过三层防线进入 Controller 后，怎么用最少代码拦截非法入参、统一兜底业务异常并规范返回体？下一篇 **《Spring Boot 由浅入深（十二）：优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装》**，带你搭出生产级接口底座！
