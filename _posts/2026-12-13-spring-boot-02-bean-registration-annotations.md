---
layout: post
title: "Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？"
date: 2026-12-13 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-02-bean-registration-annotations
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 2
tags: ["Java", "Spring", "Spring Boot", "注解", "Bean"]
description: "分清 @Component、@Service、@Repository 与 @Bean 的适用边界，讲透第三方类为何必须用 @Bean，并拆解 proxyBeanMethods 的 Full/Lite 模式避坑要点。"
---

上一篇里，我们靠 `@Component`、`@Service` 和 `@Bean` 三个注解，把业务对象交给了 Spring 容器托管，从此告别了满屏手写 `new`。可刚一上手写真实项目，新手十有八九会冒出三个疑惑：

- `@Component`、`@Service`、`@Repository` 好像都能把类注册成 Bean，**全写 `@Component` 行不行？**
- 既然在类头贴个注解就自动托管了，**为什么还要多此一举写 `@Configuration` 和 `@Bean`？**
- 翻看 Spring Boot 3 源码时，常看到 `@Configuration(proxyBeanMethods = false)`，**这串开关到底管什么用？**

今天我们顺着真实开发痛点，用 5 分钟把 Spring 注册 Bean 的两套姿势和底层小细节一次理顺。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇（本文）**：Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？
> - **第 3 篇（预告）**：Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解
> - **第 4 篇（预告）**：Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）

<!--more-->

## 一、先分清“自家组件”：贴标签四兄弟到底有何不同？

接续上一篇“餐厅后厨”的比方：Spring Boot 启动类上的 `@SpringBootApplication` 默认开启了 **组件扫描（`@ComponentScan`，大白话就是容器启动时，顺着启动类所在包一路巡检、把贴了指定标签的类自动登记入库）**。

如果翻开 `@Service`、`@Repository`、`@Controller` 的源码，你会发现它们头顶上全都贴着同一个“母标签”——`@Component`（专业叫**元注解**，即用来修饰注解的注解）。正因如此，容器巡检时都能把它们认成 Bean。但千万别以为它们只是名字不同：

| 注解 | 对应架构层 | 与 `@Component` 的实质区别 | 典型使用类 |
| :--- | :--- | :--- | :--- |
| `@Component` | 通用组件层 | 最基础的托管标记，无额外框架增强 | 工具类、消息发送器、自定义校验器 |
| `@Service` | 业务逻辑层 | 目前运行期行为与 `@Component` 一致；语义清晰，方便后续按业务层统一加切面 | `OrderService`、`PayService` |
| `@Repository` | 数据访问层 | **有额外能力**：自动开启**持久化异常转译**，把数据库框架原生异常统一转成 Spring 的 `DataAccessException` | `OrderDao`、自定义 JPA/JDBC 仓储类 |
| `@Controller` / `@RestController` | Web 控制层 | **运行期强区分**：Spring MVC 6.x 起只认带该注解的类来映射 HTTP 路由，普通 `@Component` 不再注册接口 | `OrderController` |

最易忽略的是 `@Repository` 的隐藏福利：贴上它后，Spring 内置的 `PersistenceExceptionTranslationPostProcessor` 会拦住 JPA/Hibernate 等原生持久化异常，统一转译成非受检的 `DataAccessException`，上层业务从此不必绑定具体数据库框架异常。

所以第一条选型原则很明确：**自己写的业务代码，按分层老老实实对号入座，不要偷懒全贴 `@Component`，更不要把 `@Repository` 和 `@Controller` 随便互换。**

---

## 二、真正的分水岭：什么时候必须用 `@Configuration` + `@Bean`？

理顺了类级别的贴标签注解，紧接着就撞上真实项目的两堵墙：

1. **第三方 jar 包或 JDK 里的类，你根本改不了源码。** 比如你想把 JDK 自带的 `HttpClient`、Spring Boot 3.2+ 的 `RestClient`、或者阿里云 OSS / 支付 SDK 客户端交给容器托管复用。这些类封在只读 `.jar` 包里，你总不能反编译别人源码贴一个 `@Component` 吧？
2. **创建对象前需要复杂组装，或同一类型要配多个实例。** 比如初始化 HTTP 客户端要统一设置连接超时、重定向策略，单靠类头贴一个无参注解，根本没地方写这段初始化逻辑。

这正是 `@Configuration`（配置类）与 `@Bean`（工厂方法）登场的因果所在。继续用后厨类比：

- **`@Component` 全家桶（自动登记）**：自家后厨备好的菜，直接贴标签，管家巡检自动入库——**只适合源码归你管、构造简单的自家类**。
- **`@Configuration` + `@Bean`（手工装配入库）**：外面采购的商用烤箱，改不了厂家出厂图纸，就由管家按**装配说明书（`@Configuration`）**里的**组装步骤（`@Bean` 方法）**亲手造出来、调好参数，再把返回值放进仓库托管。

看一段 Spring Boot 3.x 实战代码，把外部 JDK 的 `HttpClient` 与自家的 `@Repository`、`@Service` 串成完整闭环：

```java
package com.example.demo;
import java.net.http.HttpClient;
import java.time.Duration;
import org.springframework.context.annotation.*;
import org.springframework.stereotype.*;

// 1. 装配说明书：把“改不了源码的外部类”定制好并交给容器托管
@Configuration(proxyBeanMethods = false)
class ThirdPartyClientConfig {
    @Bean // 方法名即默认 Bean 名称，返回值由 Spring 接管为单例 Bean
    public HttpClient sharedHttpClient() {
        // 第三方/JDK 类无法贴 @Component，只能在 @Bean 方法里集中配置超时参数
        return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    }
}

// 2. 自家数据层：贴 @Repository 托管并获得持久化异常转译支持
@Repository
class OrderRepository {
    public String findOrderTitle(String orderId) { return "Spring 实战手册-" + orderId; }
}

// 3. 自家业务层：通过构造器同时注入自家 Bean 与 @Bean 注册的外部客户端
@Service
class OrderQueryService {
    private final OrderRepository orderRepository;
    private final HttpClient httpClient; // 复用配置类里装配好的全局单例

    public OrderQueryService(OrderRepository orderRepository, HttpClient httpClient) {
        this.orderRepository = orderRepository;
        this.httpClient = httpClient;
    }

    public String inspectOrder(String orderId) {
        String title = orderRepository.findOrderTitle(orderId);
        long timeoutSec = httpClient.connectTimeout().orElse(Duration.ZERO).toSeconds();
        return title + "（外部客户端超时配置：" + timeoutSec + "s）";
    }
}
```

在启动类里取出 `OrderQueryService` 调用 `inspectOrder("ORD-2026")`，输出如下：

```text
Spring 实战手册-ORD-2026（外部客户端超时配置：3s）
```

分工瞬间清爽：**自己能改源码的类用组件扫描注解，第三方库类或需复杂装配的对象统一收口进 `@Configuration` + `@Bean`。**

---

## 三、别踩隐藏深坑：`@Configuration` 的 `proxyBeanMethods` 在干嘛？

细心的读者一定注意到了，刚才代码里特意写了 `@Configuration(proxyBeanMethods = false)`。这个参数很多人只知道抄，却不清楚背后的门道。

设想一个常见写法：同一个配置类里有两个 `@Bean` 方法——`timeoutPolicy()` 和 `paymentClient()`，你在 `paymentClient()` 里直接写了 `timeoutPolicy()` 来获取超时配置。此时一个致命问题来了：**直接调用普通 Java 方法，难道不会每次都 `new` 出一个新对象，破坏 Spring 默认的单例特性吗？**

Spring 用 `proxyBeanMethods` 把配置类分成了两种运行模式，答案就藏在这里：

- **`proxyBeanMethods = true`（默认值，官方称 Full 完整模式）**：Spring 启动时会用 **CGLIB（运行期动态生成子类字节码的技术，大白话就是给配置类套一个“监工替身”）** 创建代理子类。当你在一个 `@Bean` 方法里直接调另一个 `@Bean` 方法时，监工替身会中途拦截：“别急着 `new`，容器里已有现成单例，直接把同一个实例还给你！”
- **`proxyBeanMethods = false`（官方称 Lite 轻量模式）**：关闭 CGLIB 代理，不再生成额外子类，**启动更快、内存更省**——这也是 Spring Boot 3.x 大量内置自动装配类都设为 `false` 的原因。但代价也很直接：**方法间直接互调会退化成普通 Java 调用，每调一次就 `new` 一个游离新对象！**

用一段小实验眼见为实，对比“方法内直调”与“参数注入”在 Lite 模式下的区别：

```java
package com.example.demo;
import org.springframework.context.annotation.*;

// 简单配置对象：用来观察两次拿到的到底是不是同一个内存实例
class TimeoutPolicy {
    final int seconds;
    TimeoutPolicy(int seconds) { this.seconds = seconds; }
}

// Lite 模式：关闭 CGLIB 代理，启动更轻快，但不再拦截内部方法直调
@Configuration(proxyBeanMethods = false)
class LiteModeConfig {
    @Bean
    public TimeoutPolicy timeoutPolicy() { return new TimeoutPolicy(5); }

    @Bean // ❌ 踩坑写法：直接调 timeoutPolicy() 会绕开容器，new 出游离对象
    public String badClient() {
        return "直调实例ID=" + System.identityHashCode(timeoutPolicy());
    }

    @Bean // ✅ 推荐写法：通过方法参数由 Spring 容器注入严格单例
    public String goodClient(TimeoutPolicy policy) {
        return "注入实例ID=" + System.identityHashCode(policy);
    }
}
```

把容器里的 `timeoutPolicy`、`badClient`、`goodClient` 一起打印出来，你会看到：

```text
容器单例ID=1284693
badClient  -> 直调实例ID=1975358023  （不同！白白 new 了游离对象）
goodClient -> 注入实例ID=1284693     （完全一致！复用容器唯一单例）
```

结论至此完全闭环：**与其靠 CGLIB 代理兜底方法直调，不如在 `@Bean` 方法间一律用参数列表注入依赖，再安心加上 `proxyBeanMethods = false`。** 既白赚启动提速，又杜绝误造多份实例的隐蔽 Bug。

---

## 四、新手注册 Bean 最容易踩的 2 个小坑

把上面两套机制串起来后，顺手排掉日常开发最常见的两颗雷：

1. **贴了 `@Service`，启动却报错 `NoSuchBeanDefinitionException`（找不到 Bean）？**
   九成是**包路径放偏了**。`@SpringBootApplication` 默认只扫描“主启动类所在包及其所有子包”。如果把启动类放进了 `com.example.demo.web`，那隔壁 `com.example.demo.service` 里的类根本不会被巡检到。**最佳实践：主启动类永远放在项目根包下**（如 `com.example.demo`）。
2. **把 `@Bean` 随手写进普通 `@Component` 类里？**
   Spring 语法上虽然放行，但普通组件里的 `@Bean` 同样处于 **Lite 模式**，既没有代理保护，又让“业务组件”和“装配清单”混作一团，排查配置极其头疼。请坚持**专类专用**：凡是集中装配外部对象，一律写进语义明确的 `@Configuration` 配置类。

---

## 小结与下篇预告

记住这三条选型口诀，日常写 Spring Boot 注册 Bean 再也不会纠结：

1. **自家源码按层贴标签**：通用工具用 `@Component`，业务层用 `@Service`，数据访问层用 `@Repository`（享异常转译），Web 接口层用 `@Controller` / `@RestController`（Spring MVC 路由识别）。
2. **外部类与复杂装配用 `@Bean`**：凡是第三方 jar 包、JDK 标准库里改不了源码的类，或者需要手写参数组装的对象，统一放进 `@Configuration` 配置类用 `@Bean` 注册。
3. **配置类依赖靠参数不靠直调**：在 `@Bean` 方法间尽量通过方法参数接收其他 Bean，搭配 `@Configuration(proxyBeanMethods = false)` 兼顾严格单例与轻量启动。

> 👉 **下篇预告**：细心的你肯定发现了，前两篇代码里我们一直坚持用“构造器”或“方法参数”让 Spring 注入依赖，却几乎没写过老项目里满屏可见的 `@Autowired` 字段注入。为什么 Spring 官方明确推荐构造器注入？万一两个 Service 互相依赖（A 需要 B、B 又需要 A）卡死怎么办？下一篇 **《Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解》**，带你从翻车现场一路讲到三级缓存核心原理！
