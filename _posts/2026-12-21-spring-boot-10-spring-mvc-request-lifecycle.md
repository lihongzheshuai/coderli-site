---
layout: post
title: "Spring Boot 由浅入深（十）：一次 HTTP 请求在 Spring MVC 里经历了什么？DispatcherServlet 全流程拆解"
date: 2026-12-21 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-10-spring-mvc-request-lifecycle
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 10
tags: ["Java", "Spring", "Spring MVC", "Spring Boot", "Web"]
description: "基于 Spring Boot 4.2 拆解一次 HTTP 请求在 Spring MVC 的完整流转：讲透 DispatcherServlet、路由适配、参数解析、Jackson 3 转换与异常兜底。"
---

写接口时贴上 `@RestController` 和 `@RequestBody`，前端发来 JSON 就能拿到 Java 对象并自动回 JSON。可一旦线上冒出 `415 Unsupported Media Type` 或 `400 参数绑定失败`，不少人立刻犯难：究竟卡在 Tomcat、路由匹配、JSON 转换还是异常处理？早年手写原生 `jakarta.servlet.http.HttpServlet`，每个接口都要手动判路径、读流、拼 JSON，繁琐又易错；Spring MVC 用一套分工清晰的流水线彻底终结了这些样板代码。

本文基于最新稳定版 **Spring Boot 4.2（Spring Framework 7.1、JDK 21+）**，顺着一笔 `POST /api/orders?source=app` 请求，5 分钟拆透 `DispatcherServlet` 全链路。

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
> - **第 10 篇（本文）**：一次 HTTP 请求在 Spring MVC 里经历了什么？DispatcherServlet 全流程拆解
> - **第 11 篇（预告）**：Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界
> - **第 12 篇（预告）**：优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装

<!--more-->

## 一、总控大厅：`DispatcherServlet` 与请求 6 步全景

传统 Servlet 像“病人进院挨个敲门找科室”，Spring MVC 则是**前端控制器模式（Front Controller，所有请求统一先过总分诊台再分派）**，总分诊台就是 **`DispatcherServlet`**。

引入 Boot 4.x 推荐的 `spring-boot-starter-webmvc`（旧版 `spring-boot-starter-web` 已废弃）后，框架自动将 `DispatcherServlet` 挂到根路径 `/`。它本质仍是 `jakarta.servlet.http.HttpServlet` 子类，Tomcat 收到请求后最终进入总控方法 **`doDispatch()`**，串联 6 步流水线：

```text
// 现代 REST 请求 POST /api/orders?source=app 在 DispatcherServlet 内的核心流转
HTTP 请求 ──► Tomcat ──► DispatcherServlet.doDispatch()
  ├─► 1. HandlerMapping（查通讯录）   ：命中 OrderController#create，返回 HandlerExecutionChain
  ├─► 2. HandlerAdapter（找转接头）   ：匹配 RequestMappingHandlerAdapter 接手调用
  ├─► 3. ArgumentResolver（拆参数）  ：解析 ?source=app，并经 HttpMessageConverter 读 JSON
  ├─► 4. 执行业务方法                 ：跑通下单逻辑，返回 Java 对象（或抛异常）
  ├─► 5. ReturnValueHandler（打响应）：经 HttpMessageConverter 写回 JSON 响应
  └─► 6. HandlerExceptionResolver    ：任一环抛异常时接管，输出标准错误（如 ProblemDetail）
```

**解开新手高频疑惑**：老教程常画 `ModelAndView` 与 `ViewResolver`（视图解析器），为何现在很少见？因为 **`@RestController`** 等价于 `@Controller` + `@ResponseBody`，返回值处理器 `RequestResponseBodyMethodProcessor` 直接将 JSON 写入响应流并返回 `null`，总控随即跳过模板渲染。

---

## 二、四大幕后“打工人”：从找方法到出 JSON

`DispatcherServlet` 只做调度，具体执行交给四个可插拔组件：

1. **`HandlerMapping`（路由总机）**：启动时 `RequestMappingHandlerMapping` 扫描 `@GetMapping`、`@PostMapping` 等建好路由表；请求到达后按路径与方法命中，返回 **`HandlerExecutionChain`（执行链：目标 `HandlerMethod` + 匹配路径的 `HandlerInterceptor` 拦截器）**。
2. **`HandlerAdapter`（万能转接头）**：Spring MVC 需同时兼容注解 Controller、函数式 `RouterFunction` 与静态资源。靠**适配器模式（类似电源转接头屏蔽差异）**，总控统一调 `adapter.handle(...)`，注解方法交给 **`RequestMappingHandlerAdapter`** 反射执行。
3. **`HandlerMethodArgumentResolver`（参数拆包员）**：调用方法前逐个检查形参——`@RequestParam` 取查询串、`@PathVariable` 取路径段，`@RequestBody` 则交由 `RequestResponseBodyMethodProcessor` 读请求流并委托给消息转换器。
4. **`HttpMessageConverter`（双向翻译官）**：按 `Content-Type` 与 `Accept` 完成“HTTP 报文 ↔ Java 对象”双向转换。**Spring Boot 4.2 / Spring Framework 7.1 时效提醒**：默认 JSON 引擎已升级为 **Jackson 3**，核心转换器为 **`JacksonJsonHttpMessageConverter`**（基于不可变的 `tools.jackson.databind.json.JsonMapper`）；**旧版迁移对照**：Boot 3.x（Jackson 2）的 `MappingJackson2HttpMessageConverter` 与可变 `ObjectMapper` 在 Spring 7 已标记废弃，新代码勿再强转旧类。

下面用一段精炼的 `OrderController`，把路由映射、参数拆包、Jackson 3 编解码与异常兜底一次串通：

```java
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.*;

@RestController // 组合 @Controller + @ResponseBody，返回值经消息转换器直出 JSON
@RequestMapping("/api/orders") // 供 RequestMappingHandlerMapping 注册基础路由
public class OrderController {
    // Java record 不可变入参/出参，Jackson 3 原生支持读写
    public record CreateOrderReq(String sku, int count) {}
    public record OrderResp(String orderNo, String source, String sku, int count) {}

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED) // 创建成功返回 201
    public OrderResp create(
            @RequestParam(defaultValue = "web") String source, // 参数解析器提取查询串
            @RequestBody CreateOrderReq req) {                 // JacksonJsonHttpMessageConverter 读 JSON
        if (req.count() <= 0) {
            throw new IllegalArgumentException("购买数量必须大于 0"); // 交由异常解析器接管
        }
        return new OrderResp("ORD-20261221", source, req.sku(), req.count());
    }

    // 被 ExceptionHandlerExceptionResolver 优先命中，返回 RFC 9457 标准错误 JSON
    @ExceptionHandler(IllegalArgumentException.class)
    public ProblemDetail handleIllegalArg(IllegalArgumentException ex) {
        ProblemDetail detail = ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, ex.getMessage());
        detail.setTitle("下单参数不合法"); // 自动附带 status=400 与 instance 路径
        return detail;
    }
}
```

请求 `POST /api/orders?source=app` 携带 `{"sku":"BOOK-01","count":2}` 时返回 `201` 订单 JSON；若传 `"count":0`，则跳过正常写回，由异常解析器输出 `400` 与结构化的 RFC 9457 `ProblemDetail` JSON。

---

## 三、异常兜底链、排错速查与可插拔实战

### 1. `HandlerExceptionResolver` 与线上报错速查表

`doDispatch()` 用 `try/catch` 兜住全程，抛异常后按优先级遍历解析器链：**`ExceptionHandlerExceptionResolver`**（优先找 `@ExceptionHandler` / `@RestControllerAdvice`）→ **`ResponseStatusExceptionResolver`**（处理 `@ResponseStatus`）→ **`DefaultHandlerExceptionResolver`**（将框架异常映射为标准状态码）。日常排错可直接对照下表定位卡点：

| 接口报错现象 | 实际卡在哪一环 | 常见根因与排查方向 |
| :--- | :--- | :--- |
| `404 Not Found` | `HandlerMapping` | URL 拼错，或 Controller 未被 `@ComponentScan` 扫到 |
| `405 Method Not Allowed` | `HandlerMapping` | 路径存在，但用 `GET` 误调了 `@PostMapping` |
| `415 Unsupported Media Type` | `HttpMessageConverter` | 漏传 `Content-Type: application/json`，无转换器接单 |
| `400 Bad Request` | `ArgumentResolver` / 转换器 | 必传 `@RequestParam` 缺失，或 JSON 格式/类型非法 |

### 2. 自定义参数解析器：亲手验证“可插拔”架构

多个接口都要读请求头 `X-Trace-Id` 时，无需到处注入 `HttpServletRequest`，往 `WebMvcConfigurer` 插一个自定义解析器即可收口复用（工程中三个类型分置独立 `.java` 文件）：

```java
import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.MethodParameter;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.*;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

// 1. 强类型链路载体，写在任意 Controller 形参即可自动注入
public record TraceContext(String traceId) {}

// 2. 自定义参数解析器：统一读取 X-Trace-Id 并兜底生成短链路号
public class TraceContextResolver implements HandlerMethodArgumentResolver {
    @Override
    public boolean supportsParameter(MethodParameter param) {
        return TraceContext.class.equals(param.getParameterType()); // 仅接管 TraceContext 形参
    }

    @Override
    public Object resolveArgument(MethodParameter param, ModelAndViewContainer mav,
                                  NativeWebRequest webReq, WebDataBinderFactory binder) {
        // 严格使用 Jakarta Servlet API（禁旧版 javax.servlet.*）
        HttpServletRequest req = webReq.getNativeRequest(HttpServletRequest.class);
        String tid = (req != null) ? req.getHeader("X-Trace-Id") : null;
        return new TraceContext(tid != null && !tid.isBlank()
                ? tid : UUID.randomUUID().toString().substring(0, 8)); // 缺失时生成 8 位兜底 ID
    }
}

// 3. 通过 WebMvcConfigurer 追加注册（保留全部内置解析器）
@Configuration
public class WebTraceConfig implements WebMvcConfigurer {
    @Override
    public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
        resolvers.add(new TraceContextResolver());
    }
}
```

挂入后只需在 `OrderController#create` 形参加一个 `TraceContext trace`，进入业务代码前即自动完成 Header 提取与空值兜底。

---

## 小结与下篇预告

走完一次请求的 `DispatcherServlet` 全程，核心脉络归结为三点：

1. **总控分流**：`DispatcherServlet` 作为前端控制器在 `doDispatch()` 中串联全流程；现代 `@RestController` 直出 JSON，绕过模板视图渲染。
2. **分工插拔**：`HandlerMapping` 找路由、`HandlerAdapter` 屏蔽调用差异、`ArgumentResolver` 拆参数、`HttpMessageConverter`（Boot 4.2 默认 Jackson 3 `JacksonJsonHttpMessageConverter`）做双向编解码。
3. **异常闭环**：全程由 `HandlerExceptionResolver` 链兜底，优先走 `@ExceptionHandler` 返回 `ProblemDetail`，再由默认解析器精准映射 400、405、415 状态码。

> 👉 **下篇预告**：今天看到 `HandlerExecutionChain` 里藏着 **Interceptor（拦截器）**，可项目里往往同时还有 Servlet **Filter** 和 Spring **AOP**——下一篇 **《Spring Boot 由浅入深（十一）：Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界》**，带你把三层嵌套顺序与选型铁律一次理清！
