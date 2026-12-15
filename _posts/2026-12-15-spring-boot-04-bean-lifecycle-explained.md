---
layout: post
title: "Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）"
date: 2026-12-15 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-04-bean-lifecycle-explained
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 4
tags: ["Java", "Spring", "Spring Boot", "Bean生命周期"]
description: "用一张全景流程图按时间顺序串起 Spring Bean 从实例化、属性填充、Aware 回调、BeanPostProcessor 前后置增强（含 AOP 代理诞生点）到初始化与销毁的 7 大节点，讲清各扩展点实战选型与避坑。"
---

上一篇讲三级缓存时，我们反复提到“先造毛坯、再搬家具、最后初始化并套上 AOP 代理”。实际开发里，只要没理顺这套先后次序，很容易踩进三类经典坑：

- 构造方法里直接读 `@Value` 配置或调字段注入的组件，启动当场抛 `NullPointerException`；
- 线上发版停机时，本地缓存没来得及刷盘、连接池没关干净，引发短暂报错；
- 听说 `@Transactional` 和日志切面会给对象套一层代理壳，可这层壳到底是在哪一刻套上去的？

根源都在同一件事：**Spring Bean 生命周期（一个对象从被容器创建、装配、增强到停机销毁的完整“一生”）**。今天用 5 分钟，借一张流程图把 7 大节点与实战扩展点彻底讲透。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇**：[Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/)
> - **第 4 篇（本文）**：Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）
> - **第 5 篇（预告）**：Spring Boot 由浅入深（五）：Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战
> - **第 6 篇（预告）**：Spring Boot 由浅入深（六）：为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解

<!--more-->

## 一、一张流程图：看懂 Bean 从“毛坯”到“退役”的 7 道关卡

普通 Java 对象手动 `new` 完、用毕等 JVM 回收即可；而 Spring Bean 像一套精装房，从毛坯封顶、搬家具、挂门牌、质检改装到体面拆除，按 Spring Framework 6.x 源码主线严格走完 7 关：

```text
// Spring 单例 Bean 生命周期 7 步全景（按真实执行顺序从上到下）
1. [实例化 Instantiation] 调构造方法 new 出毛坯对象（字段注入尚未开始）
   ↓
2. [属性填充 Populate] 解析 @Autowired/@Value 等，把依赖和配置塞进对象
   ↓
3. [基础 Aware 回调] 依次回调 BeanNameAware → BeanFactoryAware 等
   ↓
4. [初始化前置处理] BeanPostProcessor#postProcessBeforeInitialization
   ├─ 内置处理器触发 ApplicationContextAware 等
   ├─ 自定义 BeanPostProcessor 前置拦截
   └─ 内置处理器反射调用 @PostConstruct（JSR-250）
   ↓
5. [正式初始化] ① InitializingBean#afterPropertiesSet() → ② @Bean(initMethod)
   ↓
6. [初始化后置处理] BeanPostProcessor#postProcessAfterInitialization
   └─ ★ AOP 动态代理（@Transactional/@Async/切面）在此套壳！
   ↓
--- 成品存入一级单例池，正式对外服务 ---
   ↓ (优雅停机触发 context.close())
7. [销毁阶段] ① @PreDestroy → ② DisposableBean#destroy() → ③ @Bean(destroyMethod)
```

看懂这张图，开头的第一个困惑立刻闭环：**为何构造方法里读 `@Value` 或字段注入会空指针？** 因为第 1 步实例化跑在第 2 步属性填充前！依赖注入配置的预热逻辑，都应挪到第 4、5 步（如 `@PostConstruct`）。

---

## 二、吃透 4 类核心扩展点：实战怎么选、防什么坑？

### 1. Aware 回调：让 Bean “感知”容器元数据

**Aware 接口（大白话就是“感知能力”接口）** 让 Bean 反向拿到容器信息，如 `BeanNameAware` 获取自身 Bean 名、`ApplicationContextAware` 获取容器上下文用于动态取 Bean。

> 💡 **避坑**：`BeanNameAware`、`BeanFactoryAware` 在第 3 步触发，而 `ApplicationContextAware` 由内置处理器在第 4 步前置处理中注入。能用构造器注入依赖时，切勿滥用 `ApplicationContextAware` 手动 `getBean`。

### 2. 三种初始化方式选型（附 Boot 3.x 必避坑）

依赖塞齐后常做**缓存预热、配置校验、建连**。三种回调的执行顺序固定为：**`@PostConstruct` → `InitializingBean#afterPropertiesSet()` → `@Bean(initMethod)`**。

为何 `@PostConstruct` 最先跑？因为它由内置的 `CommonAnnotationBeanPostProcessor` 在**第 4 步前置处理**中反射调用，天然早于第 5 步。

| 初始化方式 | 与 Spring 耦合度 | 实战最佳使用场景 |
| :--- | :--- | :--- |
| **`@PostConstruct`**（首选） | 零耦合（Java 标准注解） | **自家业务 Bean** 做缓存预热、启动校验 |
| **`@Bean(initMethod = "...")`** | 零代码侵入（配置声明） | **第三方 jar 包类**（改不了源码）指定启动逻辑 |
| **`InitializingBean`** 接口 | 强耦合（Spring 专有） | 仅编写**底层框架或公共中间件**时使用 |

> ⚠️ **Spring Boot 3.x 避坑**：Spring 6 全面迁至 Jakarta EE，必须导入 **`jakarta.annotation.PostConstruct`** 与 **`jakarta.annotation.PreDestroy`**，误导入旧版 `javax.annotation.*` 会静默失效。

### 3. `BeanPostProcessor`：AOP 代理的真正诞生地

**`BeanPostProcessor`（Bean 后置处理器）** 是容器级的“流水线质检与改装外挂”，几乎每个 Bean 初始化前后都会路过它：

- **`postProcessBeforeInitialization`（初始化前）**：内置处理器在此驱动 `@PostConstruct` 与 `ApplicationContextAware`；业务常用它做统一校验或注解扫描。
- **`postProcessAfterInitialization`（初始化后）**：**Spring AOP（`AbstractAutoProxyCreator`）主战场！** 初始化完毕后，若命中 `@Transactional`、`@Async` 或切面，处理器返回**动态代理对象（替身外壳）**替换原对象入池，外部调用便自带事务或日志增强。

### 4. 销毁阶段与 2 个高频线上陷阱

容器关闭时，销毁顺序与初始化对称：**`@PreDestroy` → `DisposableBean#destroy()` → `@Bean(destroyMethod)`**，用于关闭线程池、刷盘缓存。两个坑须记牢：

1. **`prototype`（原型作用域）Bean 容器不管销毁**：多例对象交付后即脱管，不触发 `@PreDestroy`，资源须由调用方自行释放。
2. **线上 `kill -9` 强杀会跳过销毁回调**：发版务必发 `SIGTERM`（`kill -15`）并配 `server.shutdown=graceful` 优雅停机。

---

## 三、两段代码走通验证：亲眼看见 11 步打印顺序

下面在 Spring Boot 3.x 中写一个本地缓存预热器 `CachePreloader`（挂齐各类回调），再配一个极简 `BeanPostProcessor` 观察全程。

第一段代码定义 `CachePreloader` 与 `@Bean` 配置：

```java
package com.example.demo;
import jakarta.annotation.*;
import org.springframework.beans.factory.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;

// 演示启动预热与停机刷盘的组件，串起实例化到销毁全流程
class CachePreloader implements BeanNameAware, InitializingBean, DisposableBean {
    private String appName; // 构造时尚未注入，保持 null

    public CachePreloader() { // 第 1 步：实例化（属性尚未填充）
        System.out.println("1.[实例化] 构造器执行, appName=" + this.appName);
    }
    @Value("${spring.application.name:order-service}") // 第 2 步：属性填充
    public void setAppName(String appName) {
        this.appName = appName;
        System.out.println("2.[属性填充] 注入配置 -> appName=" + appName);
    }
    @Override // 第 3 步：Aware 回调获取自身 Bean 名称
    public void setBeanName(String name) { System.out.println("3.[Aware] beanName=" + name); }
    @PostConstruct // 第 5 步：由内置后置处理器触发，早于 afterPropertiesSet
    public void postConstruct() { System.out.println("5.[初始化-1] @PostConstruct 预热(" + appName + ")"); }
    @Override // 第 6 步：InitializingBean 接口回调
    public void afterPropertiesSet() { System.out.println("6.[初始化-2] afterPropertiesSet"); }
    // 第 7 步：自定义初始化方法
    public void customInit() { System.out.println("7.[初始化-3] @Bean(initMethod) 加载热点缓存"); }
    @PreDestroy // 第 9 步：优雅停机销毁第一棒
    public void preDestroy() { System.out.println("9.[销毁-1] @PreDestroy 刷盘缓存快照"); }
    @Override // 第 10 步：DisposableBean 接口回调
    public void destroy() { System.out.println("10.[销毁-2] DisposableBean.destroy"); }
    // 第 11 步：自定义销毁方法
    public void customDestroy() { System.out.println("11.[销毁-3] @Bean(destroyMethod) 关闭连接"); }
}

@Configuration(proxyBeanMethods = false) // 配置类：挂载第三方风格的初始化与销毁方法
class LifecycleConfig {
    @Bean(initMethod = "customInit", destroyMethod = "customDestroy")
    public CachePreloader cachePreloader() { return new CachePreloader(); } // 交给容器托管
}
```

第二段代码注册轻量 `BeanPostProcessor`，仅追踪 `cachePreloader` 初始化前后的拦截点：

```java
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.stereotype.Component;

@Component // 容器级后置处理器：拦截 Bean 初始化前后
class LifecycleTracePostProcessor implements BeanPostProcessor {
    @Override
    public Object postProcessBeforeInitialization(Object bean, String name) {
        if ("cachePreloader".equals(name)) { // 第 4 步：早于内置 @PostConstruct 执行
            System.out.println("4.[前置处理] postProcessBeforeInitialization");
        }
        return bean; // 须返回 bean，切忌返回 null 打断后续链条
    }
    @Override
    public Object postProcessAfterInitialization(Object bean, String name) {
        if ("cachePreloader".equals(name)) { // 第 8 步：Spring AOP 正是在此返回代理壳
            System.out.println("8.[后置处理] postProcessAfterInitialization(AOP 代理诞生)");
        }
        return bean;
    }
}
```

启动容器并调用 `context.close()` 优雅停机，控制台按序输出 11 行日志，与流程图严丝合缝：

```text
// 启动创建 → 对外服务 → 优雅关闭的完整实测输出
1.[实例化] 构造器执行, appName=null
2.[属性填充] 注入配置 -> appName=order-service
3.[Aware] beanName=cachePreloader
4.[前置处理] postProcessBeforeInitialization
5.[初始化-1] @PostConstruct 预热(order-service)
6.[初始化-2] afterPropertiesSet
7.[初始化-3] @Bean(initMethod) 加载热点缓存
8.[后置处理] postProcessAfterInitialization(AOP 代理诞生)
--- Bean 存入一级单例池，正式对外服务 ---
9.[销毁-1] @PreDestroy 刷盘缓存快照
10.[销毁-2] DisposableBean.destroy
11.[销毁-3] @Bean(destroyMethod) 关闭连接
```

第 1 行亲眼印证构造器里读不到 `@Value`；第 5 行执行 `@PostConstruct` 时 `order-service` 已就绪；第 4、8 行像括号包裹整个初始化，直观点明 AOP 代理的精准落点。

---

## 小结与下篇预告

记住三条实战铁律，排查启动和停机问题不再靠猜：

1. **划清构造与初始化边界**：构造方法只做简单赋值，凡用到注入属性或外部资源的预热逻辑，统一挪到初始化阶段，杜绝启动空指针。
2. **选对回调、认准 Jakarta**：自家类首选 `jakarta.annotation.PostConstruct` 与 `@PreDestroy`；第三方类用 `@Bean(initMethod/destroyMethod)`；生产发版坚持优雅停机并留意原型 Bean 不走容器销毁。
3. **盯住 `BeanPostProcessor` 枢纽**：前置阶段撑起 `@PostConstruct` 与 `ApplicationContextAware`，后置阶段正是 Spring AOP 代理诞生现场。

> 👉 **下篇预告**：今天我们在第 6 关找到了 **AOP 动态代理诞生的位置**。可 Spring 究竟怎么给 Bean 套上“增强外壳”？JDK 动态代理与 CGLIB 有何区别？切面为何常默默失效？下一篇 **《Spring Boot 由浅入深（五）：Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战》**，带你从原理到实战彻底玩转 AOP！
