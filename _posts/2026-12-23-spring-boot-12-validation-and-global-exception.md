---
layout: post
title: "Spring Boot 由浅入深（十二）：优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装"
date: 2026-12-23 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-12-validation-and-global-exception
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 12
tags: ["Java", "Spring", "Spring Boot", "REST API", "异常处理"]
description: "基于 Spring Boot 4.2 搭生产级接口骨架：Jakarta Validation 分组校验替代 if 判空，配合业务异常、@RestControllerAdvice 与 ApiResponse 统一收口。"
---

请求穿过上一篇“三层门禁”进入 Controller 后，业务代码常陷入另一种混乱：接口开头写满 `if` 判空，方法里套着层层 `try/catch`，报错格式各异，甚至把空指针堆栈甩给前端。

根源在于：**参数校验、异常分流与响应结构被混写进了每个业务方法。** 本文基于 **Spring Boot 4.2（4.2.1 GA，Spring Framework 7.1、JDK 21+）**，搭出一套可直接复用的生产级接口骨架。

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
> - **第 12 篇（本文）**：优雅写业务接口——参数校验、@RestControllerAdvice 全局异常与统一返回封装
> - **第 13 篇（预告）**：@Async 异步执行为什么有时变成同步甚至 OOM？自定义线程池实战
> - **第 14 篇（预告）**：@Scheduled 定时任务单线程阻塞陷阱与多实例防重入实战

<!--more-->

## 一、先定“标准外卖盒”：统一返回与异常分级

把接口响应比作**标准外卖盒**：无论装订单详情还是“库存不足”提示，盒面字段永远一致，前端一套拦截器即可拆盒。

1. **统一返回 `ApiResponse<T>`**：固定 `code`（`0` 成功、非零为错误码）、`message`（人话提示）、`data`（成功载荷，失败为 `null`）与 `timestamp`，用 Java `record` 定义天然不可变。开放 API 也可开启 Boot 4.2 内置 **RFC 9457 `ProblemDetail`**（`spring.mvc.problemdetails.enabled=true`），二者走同一套异常拦截链。
2. **异常分两级**：在 Service 返回 `boolean` 或直接抛 `RuntimeException`，会把“密码错”和“数据库断连”混成一团。应明确切分——**可预期业务异常（`BizException`）**带错误码直接抛出，保持主流程直线清爽；**不可预期系统异常（NPE、SQL 报错）**只记后端堆栈，对外脱敏兜底。

---

## 二、声明式参数校验：Jakarta Validation 与分组实战

告别满屏 `if` 判空的武器是 **Jakarta Bean Validation（声明式校验规范：以注解贴规则，框架进业务前自动拦截）**。

**Spring Boot 4.2 / Spring Framework 7.1 要点**：
- **依赖与包名**：Boot 4.x 用 **`spring-boot-starter-webmvc`** 替代旧版 `spring-boot-starter-web`（仅作 3.x 迁移对照），校验须另引 **`spring-boot-starter-validation`**（Jakarta Validation 3.1 + Hibernate Validator 9.x，漏引静默失效）；包路径严守 **`jakarta.validation.*`**（旧版 `javax.*` 已淘汰）。
- **分组解冲突**：新增禁传 `id`、修改必传 `id`。建两个标记接口并**继承 `Default`**（防未标 `groups` 字段被跳过），在形参用 **`@Validated(CreateGroup.class)`** 按组激活（`@Valid` 不支持分组，常用于嵌套对象级联校验）。
- **两类校验异常**：`@RequestBody` 失败抛 **`MethodArgumentNotValidException`**；`@PathVariable`/`@RequestParam` 贴 `@Min(1)` 时，Spring 6.1+（含 Boot 4.2）由 `HandlerMethodValidator` 自动接管，**无需类级 `@Validated`**，失败抛 **`HandlerMethodValidationException`**。

下面代码将 `ApiResponse`、`BizException`、分组 DTO 与 Controller 串通（工程中按类分文件）：

```java
import jakarta.validation.constraints.*;
import jakarta.validation.groups.Default;
import java.time.Instant;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

// 1. 统一返回盒（Java record 不可变，Jackson 3 原生读写）
public record ApiResponse<T>(int code, String message, T data, long timestamp) {
    public static <T> ApiResponse<T> ok(T d) { return new ApiResponse<>(0, "ok", d, Instant.now().toEpochMilli()); }
    public static ApiResponse<Void> fail(int c, String m) { return new ApiResponse<>(c, m, null, Instant.now().toEpochMilli()); }
}
// 2. 可预期业务异常：携带约定错误码，业务层直接抛出免层层判错
public class BizException extends RuntimeException {
    private final int code;
    public BizException(int code, String msg) { super(msg); this.code = code; }
    public int getCode() { return code; }
}
// 3. 分组标记接口：继承 Default，保证未标 groups 的字段照常生效
public interface CreateGroup extends Default {}
public interface UpdateGroup extends Default {}
// 4. 入参 DTO：同一对象兼顾新增与修改校验
public record UserReq(
        @Null(groups = CreateGroup.class, message = "新增不能指定 id")
        @NotNull(groups = UpdateGroup.class, message = "修改必传 id") Long id,
        @NotBlank(message = "用户名不能为空") String username,
        @Email(message = "邮箱格式非法") @NotBlank(message = "邮箱不能为空") String email) {}
// 5. 清爽业务接口：零 if 判空、零 try/catch
@RestController @RequestMapping("/api/users")
public class UserController {
    @PostMapping // 按 CreateGroup 校验请求体，失败抛 MethodArgumentNotValidException
    public ApiResponse<String> create(@Validated(CreateGroup.class) @RequestBody UserReq req) {
        if ("admin".equalsIgnoreCase(req.username())) throw new BizException(40009, "用户名 admin 已被保留");
        return ApiResponse.ok("已创建：" + req.username());
    }
    @GetMapping("/{id}") // Boot 4.2 无需类级 @Validated，失败抛 HandlerMethodValidationException
    public ApiResponse<String> detail(@Min(value = 1, message = "ID 必须大于 0") @PathVariable Long id) {
        return ApiResponse.ok("用户 #" + id);
    }
}
```

---

## 三、`@RestControllerAdvice` 全局异常兜底：一站式收口

异常抛出后，第 10 篇的 `HandlerExceptionResolver` 优先命中 **`@RestControllerAdvice`**（`@ControllerAdvice` + `@ResponseBody` 合体，专管 JSON 接口的全局异常切面），按“具体到宽泛”匹配 `@ExceptionHandler`。

守住**日志分级铁律**：校验与 `BizException` 属正常拦截，打 **`WARN`** 防刷爆告警；未知 `Exception` 记 **`ERROR` 堆栈**（配合第 11 篇 MDC `Trace-Id` 定位），对外返脱敏文案。

```java
import java.util.Objects;
import java.util.stream.Collectors;
import org.slf4j.*;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.method.annotation.HandlerMethodValidationException;

@RestControllerAdvice // 全局捕获 @RestController 异常并统一返回 ApiResponse
public class GlobalExceptionHandler {
    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    // 1. @RequestBody DTO 校验失败
    @ExceptionHandler(MethodArgumentNotValidException.class) @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleBodyValid(MethodArgumentNotValidException ex) {
        String msg = ex.getBindingResult().getFieldErrors().stream()
                .map(e -> e.getField() + ": " + e.getDefaultMessage()).collect(Collectors.joining("；"));
        log.warn("请求体校验失败：{}", msg);
        return ApiResponse.fail(40001, msg);
    }
    // 2. 路径/查询参数校验失败（Spring 7 用 getParameterValidationResults，旧版已移除）
    @ExceptionHandler(HandlerMethodValidationException.class) @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleMethodValid(HandlerMethodValidationException ex) {
        String msg = ex.getParameterValidationResults().stream().flatMap(r -> r.getResolvableErrors().stream()
                .map(e -> Objects.toString(r.getMethodParameter().getParameterName(), "param")
                        + ": " + e.getDefaultMessage())).collect(Collectors.joining("；"));
        log.warn("方法参数校验失败：{}", msg);
        return ApiResponse.fail(40001, msg);
    }
    // 3. 可预期业务异常：直出业务码与提示
    @ExceptionHandler(BizException.class) @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleBiz(BizException ex) {
        log.warn("业务拦截 [code={}]: {}", ex.getCode(), ex.getMessage());
        return ApiResponse.fail(ex.getCode(), ex.getMessage());
    }
    // 4. 最终兜底：系统故障记 ERROR 堆栈，对外脱敏
    @ExceptionHandler(Exception.class) @ResponseStatus(HttpStatus.INTERNAL_SERVER_ERROR)
    public ApiResponse<Void> handleUnknown(Exception ex) {
        log.error("系统未捕获异常", ex);
        return ApiResponse.fail(50000, "系统繁忙，请稍后重试");
    }
}
```

**三组实测闭环**：`POST /api/users` 传 `{"id":1,"username":"","email":"bad"}` 命中分支 1 返 `400` 及字段提示；`GET /api/users/0` 命中分支 2 返 `40001`；传 `username:"admin"` 由分支 3 透出 `40009`，业务层零 `try/catch`。

---

## 四、生产落地 3 个高频避坑点

| 翻车现场 | 真正原因 | 正确做法 |
| :--- | :--- | :--- |
| **用分组后普通校验失效** | `@Validated(CreateGroup.class)` 只跑该组，未标 `groups` 属 `Default` 组被跳过 | 让分组接口 `extends Default` |
| **`ResponseBodyAdvice` 盲目包壳** | 无差别包裹易把 `String` 转成 `ClassCastException`，还会破坏文件流与 Actuator | 显式返回 `ApiResponse.ok(...)` 最稳；用 Advice 须限 `basePackages` 并放行 `String`/`ProblemDetail` |
| **Filter / Security 异常漏捕** | `@RestControllerAdvice` 在 `DispatcherServlet` 内，接不到外层 Filter 异常 | 在 `SecurityFilterChain` 配 `AuthenticationEntryPoint` 与 `AccessDeniedHandler` 写 JSON |

---

## 小结与下篇预告

1. **契约先行**：`ApiResponse<T>` 统一包装（开放 API 可选 RFC 9457 `ProblemDetail`），`BizException` 隔离业务拦截与系统故障。
2. **校验声明化**：Boot 4.2 配 `spring-boot-starter-webmvc` 与 `spring-boot-starter-validation`，坚持 `jakarta.validation.*` 与继承 `Default` 的分组，兜住 `MethodArgumentNotValidException` 与 `HandlerMethodValidationException`。
3. **兜底讲纪律**：`@RestControllerAdvice` 按具体到宽泛接管，业务打 `WARN`、系统故障打 `ERROR` 并脱敏，Filter 异常交安全链收口。

> 👉 **下篇预告**：同步接口已写得清爽利落，可遇到发短信、导报表这类耗时任务，贴 `@Async` 就真能异步加速吗？为什么线上常退化成同步甚至 OOM？下一篇 **《Spring Boot 由浅入深（十三）：@Async 异步执行为什么有时变成同步甚至 OOM？自定义线程池实战》**，带你管住异步线程池！
