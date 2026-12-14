---
layout: post
title: "Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解"
date: 2026-12-14 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-03-constructor-injection-and-circular-dep
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 3
tags: ["Java", "Spring", "Spring Boot", "依赖注入", "循环依赖"]
description: "拆解 @Autowired 字段注入在单元测试、空指针与隐藏循环依赖上的 3 大隐患，用大白话分步讲透 Spring 三级缓存如何破解循环依赖、为何构造器循环依赖直接报错，附实战拆环方案。"
---

翻开老 Spring 项目，满屏都是贴在 `private` 属性上的 `@Autowired`——写起来确实省事。可新版 IDEA 总标黄提醒 **`Field injection is not recommended`（不推荐字段注入）**，Spring Framework 6.x 官方文档也明确力推**构造器注入**。

更让人疑惑的是：兴冲冲把老代码改成构造器注入，项目一启动却报错“循环依赖”！为什么以前字段注入能跑，换到构造方法里就翻车？今天用 5 分钟，顺着踩坑现场讲透**构造器注入的优势**与 **Spring 三级缓存破解循环依赖的机制**。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇（本文）**：Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解
> - **第 4 篇（预告）**：Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）
> - **第 5 篇（预告）**：Spring Boot 由浅入深（五）：Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战

<!--more-->

## 一、先看痛点：`@Autowired` 字段注入埋了哪 3 颗雷？

Spring 注入依赖主要有三种姿势：**字段注入**（属性贴 `@Autowired`）、**Setter 注入**（`setXxx` 方法贴注解）和**构造器注入**（构造方法传参）。字段注入被官方劝退，在于三颗隐蔽地雷：

1. **脱离容器写单测别扭，一 `new` 就空指针（NPE）**
   字段注入靠 Spring 在运行期用 **Java 反射（绕开 `private` 限制强行塞值）** 完成装配。脱离容器直接 `new` 对象跑单测时，无参入口塞不进依赖，字段全是 `null`，一调就抛 `NullPointerException`。
2. **无法用 `final` 锁定依赖，对象处于“半残”风险态**
   `final` 字段必须在构造完成前赋值，字段注入办不到，导致对象可能缺依赖流转或在运行期被误改；构造器注入配 `final`，确保对象诞生即完整且**不可变（Immutable）**。
3. **掩盖“职责臃肿”与“循环依赖”**
   属性上连贴十个 `@Autowired` 毫无痛感，不知不觉写出“上帝类”；换成构造器注入，参数拉成一长串会立刻逼你拆分职责。且老版本配置下，字段注入还会悄悄绕过部分循环依赖，把耦合隐患藏到线上。

看一段精炼对比代码，一眼分清两者在单测与安全性上的差距：

```java
package com.example.demo;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

// 极简依赖组件：演示注入是否生效
@Service
class SmsClient {
    public String send(String msg) { return "已发送：" + msg; }
}

// ❌ 反例：字段注入——脱离容器直接 new 时，私有字段无法传参且保持 null
@Service
class FieldOrderService {
    @Autowired // 靠容器反射塞值，无法加 final 锁定
    private SmsClient smsClient;
    public String create(String id) { return smsClient.send("订单 " + id); }
}

// ✅ 正例：构造器注入——final 锁定依赖，单构造器可直接省略 @Autowired
@Service
class ConstructorOrderService {
    private final SmsClient smsClient; // final 确保创建完毕后永不为 null 且不可改
    // Spring 4.3+ / Boot 3.x 规范：仅有一个构造方法时，容器自动按类型注入
    public ConstructorOrderService(SmsClient smsClient) { this.smsClient = smsClient; }
    public String create(String id) { return smsClient.send("订单 " + id); }
}
```

不启动 Spring 容器，直接用纯 Java 单元测试调用两者：

```text
// 字段注入：new FieldOrderService().create("ORD-1")
--> 抛出 NullPointerException（smsClient 为 null，必须靠容器或反射硬塞）
// 构造器注入：new ConstructorOrderService(new SmsClient()).create("ORD-1")
--> 输出：已发送：订单 ORD-1（零容器直接传入真实对象或 Mock 替身，毫秒跑通）
```

> 💡 **省力技巧**：嫌手写构造方法啰嗦，团队常用 **Lombok** 的 `@RequiredArgsConstructor`（自动为所有 `final` 字段生成构造器），代码清爽度与字段注入持平。

---

## 二、切到构造器就报错？认清循环依赖与 Boot 3.x 规则

改用构造器注入时，最常撞上**循环依赖（Circular Dependency，即 A 依赖 B、B 又反依赖 A，互相卡脖子）**——如 `OrderService` 下单调 `CouponService` 核销券，`CouponService` 验券又回头调 `OrderService` 查历史订单。

先明确 Spring Boot 3.x 的硬规则：**自 Spring Boot 2.6 起（含全部 3.x），官方默认把 `spring.main.allow-circular-references` 设为 `false`**。无论字段还是构造器注入，只要成环，启动一律快速失败报错，逼你在设计期把环拆掉。

但面试与老项目排障仍绕不开这个追问：**若手动把开关改回 `true`（或在原生 Spring 里），为何字段/Setter 注入能跑通，构造器注入依旧必死无疑？** 秘密全在 Spring 的**三级缓存**。

---

## 三、大白话讲透三级缓存：为何救得了字段，救不了构造器？

理解三级缓存，先分清 Spring 造单例 Bean 的两道工序，用“盖房子”一秒对上号：

- **实例化（Instantiation）**：调构造方法 `new` 出空壳对象，好比**毛坯房封顶**——已有门牌号（内存地址），屋里空空如也。
- **属性填充与初始化（Populate & Initialize）**：给字段塞依赖、执行初始化回调，好比**搬家具进屋**，完工才算精装成品。

`DefaultSingletonBeanRegistry` 内置三张 `Map` 仓库（即**三级缓存**）：

1. **一级缓存 `singletonObjects`（成品库）**：已走完实例化、属性填充与初始化的完整单例 Bean。
2. **二级缓存 `earlySingletonObjects`（半成品库）**：刚造好毛坯、尚未填完属性，但已被提前拿走引用的早期对象。
3. **三级缓存 `singletonFactories`（半成品加工厂）**：存按需触发的**回调工厂（`ObjectFactory`）**——仅在真遇循环依赖时调用，产出早期引用（若需 AOP 代理，就在此刻提前生成代理）。

允许循环依赖时，A、B 通过**字段注入**互相依赖，Spring 靠这 5 步拆解死结：

```text
// 字段循环依赖时的三级缓存 5 步脱困流程
1. 造 A：调无参构造造出 A 的“毛坯” -> 把 A 的回调工厂登记进【三级缓存】
2. 填 A：发现缺 B -> 暂停 A，转头去造 B
3. 造 B：造出 B 的“毛坯”登记进三级缓存 -> 填属性时回头找 A
4. 破环：B 查一、二级未果，在【三级缓存】命中 A 的工厂 -> 产出 A 早期引用升入【二级缓存】
         -> B 拿到 A 的引用完成组装，正式迁入【一级成品库】
5. 收尾：回到 A，从一级库拿到完整 B 填进字段 -> A 初始化完毕，迁入【一级成品库】！
```

走完流程，两大高频追问迎刃而解：

- **为何构造器循环依赖彻底无解？**
  构造器注入把“要 B”提前到了**第一步实例化阶段**。`new A(b)` 还没跑完，**连 A 的毛坯壳子都没造出来，根本没引用可放进三级缓存**！B 回头要 A 时三层缓存全空，Spring 发现 A 已在创建中，立刻抛出 `BeanCurrentlyInCreationException` 宣告死锁。
- **为何非要三级缓存，两级不够吗？**
  为兼容 **AOP 代理（如 `@Transactional` 事务在运行期给对象套一层增强外壳）**。正常流程在初始化后才造代理；三级缓存存一份“按需回调”，**无循环依赖不提前造代理，真撞环才由工厂提前造代理放进二级缓存**——既守住生命周期规范，又保证 B 拿到的引用与最终成品是同一个代理对象。

---

## 四、实战闭环：线上撞上循环依赖怎么解？

认清本质就能明白：**构造器注入启动即报错，其实是帮你早揪架构耦合的体检仪。** 遇到循环依赖按优先级用这三招：

1. **首选正道：下沉公共能力，彻底拆环（覆盖 90% 场景）**——把 A、B 互相调用的查询或校验抽成更底层的第三组件 C，将 `A ↔ B` 掰直成单向的 `A → C`、`B → C`。
2. **次选过渡：给构造器参数贴 `@Lazy` 延迟注入**——老系统暂不便重构时，在某一方参数前加 `@Lazy`，启动先塞轻量占位代理，真调方法时再解析真实 Bean，先打断启动死锁。
3. **慎用止痛药**：开启 `spring.main.allow-circular-references=true` 既救不了构造器，也只是把耦合隐患藏到地毯下。

看一段完整改造代码，通过抽出底层 `OrderHistoryReader` 根治循环依赖（附 `@Lazy` 过渡注释）：

```java
package com.example.demo;
import org.springframework.stereotype.Service;

// 1. 下沉底层组件：承接原本被 Order 与 Coupon 互相调用的查询能力
@Service
class OrderHistoryReader {
    // 独立查询历史订单数，不依赖任何上层业务 Service
    public int countOrders(String userId) { return 3; }
}

// 2. 优惠券服务：单向依赖底层组件，彻底砍断对 OrderService 的反向依赖
@Service
class CouponService {
    private final OrderHistoryReader historyReader;
    public CouponService(OrderHistoryReader historyReader) { this.historyReader = historyReader; }

    public String verifyAndUse(String userId, String code) {
        int history = historyReader.countOrders(userId); // 复用下沉能力完成资格校验
        return "校验通过（历史订单" + history + "笔），核销券：" + code;
    }
}

// 3. 订单服务：保持构造器注入，形成严格单向依赖（Order -> Coupon -> Reader）
@Service
class OrderService {
    private final CouponService couponService;
    // 老代码暂难拆环时，可在参数前加 @Lazy 临时过渡：public OrderService(@Lazy CouponService ...)
    public OrderService(CouponService couponService) { this.couponService = couponService; }

    public String placeOrder(String userId, String code) {
        return "下单成功 | " + couponService.verifyAndUse(userId, code);
    }
}
```

保持 Spring Boot 3.x 默认配置零改动，启动后调用 `orderService.placeOrder("U-100", "SAVE20")`，控制台顺利输出：

```text
// 严格单向依赖启动正常，彻底告别 BeanCurrentlyInCreationException
下单成功 | 校验通过（历史订单3笔），核销券：SAVE20
```

---

## 小结与下篇预告

记住三条实战铁律，彻底掌握依赖注入与循环依赖：

1. **必需依赖用构造器注入**：配 `final` 锁定不可变性、单构造器省 `@Autowired`（可搭 Lombok `@RequiredArgsConstructor`），告别单测空指针并预警职责臃肿。
2. **分清三级缓存的能力边界**：三级缓存（`singletonObjects`、`earlySingletonObjects`、`singletonFactories`）靠“先建毛坯、再借工厂按需暴露早期引用（兼顾 AOP）”化解字段/Setter 循环依赖；构造器循环依赖卡在实例化阶段，必然报错。
3. **治本而非掩盖**：Spring Boot 3.x 默认禁止循环依赖，报错首选**下沉公共组件拆环**，老代码过渡可用 `@Lazy`，切忌盲开全局兼容开关。

> 👉 **下篇预告**：今天拆解三级缓存时，我们反复提到**实例化（造毛坯）**、**属性填充（搬家具）**、**初始化回调与 AOP 代理**。一个 Bean 从创建到销毁究竟要过哪几道关卡？`@PostConstruct` 和 `BeanPostProcessor` 插在哪里？下一篇 **《Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）》**，一张图彻底讲透！
