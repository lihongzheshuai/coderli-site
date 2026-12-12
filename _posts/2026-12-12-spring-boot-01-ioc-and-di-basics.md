---
layout: post
title: "Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？"
date: 2026-12-12 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-01-ioc-and-di-basics
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 1
tags: ["Java", "Spring", "Spring Boot", "IoC", "依赖注入"]
description: "《Spring Boot 由浅入深实战系列》开篇：从业务代码随手 new 导致的耦合痛点出发，用后厨备菜类比讲透 IoC 控制反转、容器托管 Bean 与构造器依赖注入，附中文注释对比代码与避坑指南。"
---

刚学 Java 时，最顺手的动作莫过于 `new`——发短信就 `new SmsSender()`，查库就 `new UserDao()`，简单直接。可一进公司接手 Spring Boot 项目，老同事往往会拦住你：**“写业务 Service 别到处自己 `new`，交给 Spring 管！”**

很多初学者都会犯嘀咕：明明一行 `new` 能解决的事，为什么框架非要绕个弯搞出 **IoC**、**Bean**、**依赖注入（DI）** 这些拗口概念？作为《Spring Boot 由浅入深实战系列》开篇，今天不背八股、不翻晦涩源码，用 5 分钟从真实开发痛点出发，把 Spring 最底层的核心思想彻底理顺。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇（本文）**：Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？
> - **第 2 篇（预告）**：Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？
> - **第 3 篇（预告）**：Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解

<!--more-->

## 一、先看痛点：随手 `new` 对象，为什么项目一大就寸步难行？

先看一个日常再熟悉不过的业务场景：**用户下单成功后，订单服务顺手发一条通知。** 如果不用 Spring，最直觉的 Java 写法通常是这样：

```java
// 传统短信发送器：负责调用外部短信通道
class SmsSender {
    private final String apiKey;

    public SmsSender(String apiKey) {
        this.apiKey = apiKey;
    }

    public void send(String orderId, String content) {
        System.out.println("[短信-" + apiKey + "] 订单 " + orderId + "：" + content);
    }
}

// 传统订单服务：业务类自己动手 new 出依赖的工具对象
class LegacyOrderService {
    // 痛点根源：把具体的“短信实现”和“密钥参数”全部写死在订单类内部
    private final SmsSender smsSender = new SmsSender("aliyun-key-01");

    public void createOrder(String orderId) {
        System.out.println("创建订单成功：" + orderId);
        // 下单逻辑与 SmsSender 焊死，后续换渠道或写测试都无从下手
        smsSender.send(orderId, "您的订单已确认");
    }
}
```

写完一跑似乎没毛病，可只要需求稍微一变，三颗“定时炸弹”立刻接连引爆：

1. **换通知渠道被迫改核心代码**：大促短信成本太高，产品经理要求改成微信模板消息或邮件。你必须撬开已跑稳的 `LegacyOrderService`，删掉 `SmsSender` 换新类，极易顺手改出线上故障。
2. **底层参数一加，全项目连环报错**：今天 `SmsSender` 只要一个 `apiKey`，明天防超时需要新增 `timeoutMs` 参数。全项目要是有 20 个类都在自己 `new SmsSender("aliyun-key-01")`，就得翻遍工程改 20 处。
3. **单元测试几乎没法跑**：只想验证下单算价逻辑，一执行 `createOrder` 却真发出去一条收费短信！你想换个不花钱的“假发送器”（常说的 **Mock，模拟替身对象**），可 `new` 写死在内部，根本塞不进去。

追根溯源，这三个坑的共同病根只有一个——**高耦合（Coupling，大白话就是两个类像焊死的零件，改一个就得拆另一个）**。`LegacyOrderService` 本来只需操心“怎么下单”，却被迫扛下了“创建通知器、准备参数、管理生命周期”的杂活。

---

## 二、换个思路：用“餐厅后厨”听懂 IoC、容器与 DI

既然病根在于业务类管得太宽，解法就很朴素：**把“造对象、配参数、递工具”的权力从业务代码手里收走，交给一个专职大管家统一办。**

用餐厅后厨打个比方，四个常见术语一分钟就能全部对上号：

- **没有 Spring 时（传统主动控制）**：大厨炒番茄炒蛋，还得自己脱围裙去菜市场挑番茄、买鸡蛋——**获取食材的控制权在大厨（业务类）自己手里**。
- **IoC（Inversion of Control，控制反转）**：餐厅请了总后勤管家。大厨只需贴一张需求条“我需要洗好的番茄”，不管从哪进货、怎么清洗；开业前管家统一备齐摆到灶台边。**创建与组装对象的控制权，从业务代码手里“反转”给了框架**，这就是控制反转。
- **IoC 容器（IoC Container）**：就是这位总管家连同他的大仓库。在 Spring 程序里，核心代表就是 **`ApplicationContext`（应用上下文）**，负责启动时扫描清单、创建对象、按需组装并管到程序退出。
- **Bean**：放进仓库里、由 Spring 容器统一创建和管理的普通 Java 对象（例如订单服务、短信发送器）。别被名字吓住，它本质还是普通类实例，只是“在容器里上了户口”。
- **DI（Dependency Injection，依赖注入）**：IoC 是设计思想（“别自己找对象，交给管家管”），**DI 则是落地的具体动作**——大管家发现 `OrderService` 需要通知工具，就在创建它时把准备好的对象**主动塞进构造方法里**。

两行流程对比，一眼看清控制权反转的方向：

```text
传统写法：OrderService ──(主动 new)──▶ SmsSender（死死绑在一起）
Spring写法：IoC 容器 ──(造好 Bean 后主动注入)──▶ OrderService（只认接口，随时替换）
```

---

## 三、动手闭环：用 Spring Boot 改写下单通知

理顺思路后，把第一节的代码改造成标准 Spring Boot 3.x+ 写法，只需三步：

1. **抽标准（面向接口）**：抽出 `NoticeSender` 接口，只规定“能发通知”，隐藏短信还是邮件细节；
2. **上户口（注册 Bean）**：给实现类贴 `@Component`，给业务类贴 `@Service`，告诉容器“归你托管”；
3. **等投喂（构造器注入）**：删掉 `OrderService` 里的 `new`，用构造方法声明需要一个 `NoticeSender`。按 Spring Framework 6.x / Spring Boot 3.x 官方规范，类里**只有一个构造方法**时连 `@Autowired` 都可省略，还能用 `final` 锁定字段防误改。

```java
package com.example.demo;

import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.stereotype.*;

// 1. 抽象通知接口：业务层只认“能发通知”的契约，不绑定具体渠道
interface NoticeSender { void send(String orderId, String content); }

// 2. 贴 @Component 交给 Spring 容器托管，成为可被注入的 Bean
@Component
class SmsNoticeSender implements NoticeSender {
    @Override
    public void send(String orderId, String content) {
        System.out.println("[短信通道] 订单 " + orderId + "：" + content);
    }
}

// 3. 贴 @Service 托管业务类，内部彻底告别 new
@Service
class OrderService {
    private final NoticeSender noticeSender; // final 锁定依赖，防运行期篡改
    // 构造器注入：类里只有一个构造方法时，Spring 会自动按类型注入，可省略 @Autowired
    public OrderService(NoticeSender noticeSender) {
        this.noticeSender = noticeSender;
    }
    public void createOrder(String orderId) {
        System.out.println("创建订单成功：" + orderId);
        noticeSender.send(orderId, "您的订单已确认"); // 直接调用注入好的协作对象
    }
}

// 4. 启动入口：自动扫描组件并组装依赖，启动后直接验证闭环
@SpringBootApplication
public class IocDemoApplication {
    public static void main(String[] args) {
        SpringApplication.run(IocDemoApplication.class, args);
    }
    @Bean // 启动完成后自动执行，参数里的 OrderService 同样由 Spring 容器注入
    CommandLineRunner runDemo(OrderService orderService) {
        return args -> orderService.createOrder("ORD-1001");
    }
}
```

（注：为方便一口气看全貌，上面几个类合写在同一文件；实际工程按接口与类分别独立建文件即可。）

启动 `IocDemoApplication`，控制台依次输出：

```text
创建订单成功：ORD-1001
[短信通道] 订单 ORD-1001：您的订单已确认
```

全程业务代码里**一行 `new` 都没写**！回头对照第一节的三颗定时炸弹，全部完成闭环：

- **换邮件通知**：新建 `EmailNoticeSender` 实现 `NoticeSender` 交给容器托管，替换旧实现后，`OrderService` **一行不改**。
- **底层新增参数**：只需在创建短信发送器那一处补充配置，调用它的 20 个业务类完全零感知。
- **写单元测试**：测试代码甚至不必启动 Spring，直接 `new OrderService((id, msg) -> {})` 传入空 Lambda 假对象，零网络调用毫秒级跑完！

---

## 四、新手刚上手最容易踩的 2 个误区

掌握主线后，顺手排掉初学者最常踩的两颗基础雷：

1. **误区一：“我明明贴了 `@Service`，为什么自己 `new` 出来的对象依赖全是 `null`？”**
   记牢一条铁律：**Spring 只帮“容器亲手创建并托管的 Bean”做依赖注入。** 很多新手在普通工具类里随手用无参构造 `new` 出带 `@Autowired` 字段的 Service，一调立刻报空指针异常——因为自己 `new` 出来的对象对容器而言是“黑户”，容器根本不知道它存在。需要使用 Bean 时请老实通过注入获取；而像上面那样坚持**构造器注入**，还能在编译期直接拦住误 `new` 无参对象。
2. **误区二：“学了 IoC，是不是以后项目里彻底不能写 `new` 了？”**
   千万别走极端！该交给容器托管的，是**无状态、可复用的协作组件**（如 Service、Repository、Controller、第三方客户端）。而像单笔订单实体 `Order`、接口入参 DTO、方法里的临时 `ArrayList` 这类**每次请求数据都不同的短命对象**，照常放开手去 `new` 就行，绝不能塞进容器当单例共享，否则并发下数据会互相串写。

---

## 小结与下篇预告

用三句话收拢今天从痛点到解法的完整闭环：

1. **为什么告别满屏 `new`**：业务类自己 `new` 依赖会造成高耦合，换实现、改参数与写单测都会牵一发而动全身。
2. **IoC 与 DI 的关系**：**IoC（控制反转）** 是把对象创建与组装权交给 Spring 容器（`ApplicationContext`）管理的思想；**Bean** 是被托管的对象；**DI（依赖注入）** 是容器把依赖主动塞进业务类（优先用构造器注入）的具体动作。
3. **守住使用边界**：协作组件交给容器注入，切忌手写 `new` 绕开容器；承载单次请求数据的实体与临时对象则照常 `new`。

> 👉 **下篇预告**：刚才的实战代码里，我们一口气用到了 `@Component`、`@Service` 和 `@Bean` 三个注解来把对象放进容器。它们底层到底有何区别？日常项目里还有 `@Repository` 与 `@Controller`，第三方 jar 包里没法加注解的类又该怎么交给 Spring 托管？下一篇 **《Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？》**，带你一张表彻底分清所有注册姿势！
