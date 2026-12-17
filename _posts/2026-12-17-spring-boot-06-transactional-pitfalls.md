---
layout: post
title: "Spring Boot 由浅入深（六）：为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解"
date: 2026-12-17 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-06-transactional-pitfalls
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 6
tags: ["Java", "Spring", "Spring Boot", "事务", "Transactional"]
description: "从 AOP 代理、回滚规则与 ThreadLocal 线程绑定三道闸门切入，拆解 @Transactional 8 大静默失效翻车现场，附 Spring Boot 3.x 最新机制差异与最小复现修法。"
---

做交易或订单开发时，最怕遇上这种线上事故：**用户余额扣了、订单却没生成，账对不上了**。一查代码更懵——方法上明明贴了 `@Transactional`，启动也没报任何错，为什么抛异常后数据库压根没回滚？

根源在于：**声明式事务（贴一行注解就由框架自动管开启、提交与回滚）** 并非黑魔法，而是靠底层一整套机制协作；只要某个前提没对齐，事务就会**静默失效**。今天顺着上一篇的 AOP 代理原理，花 5 分钟按根因吃透线上最坑人的 8 大翻车现场。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇**：[Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/)
> - **第 4 篇**：[Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/)
> - **第 5 篇**：[Spring Boot 由浅入深（五）：Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6 篇（本文）**：Spring Boot 由浅入深（六）：为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解
> - **第 7 篇（预告）**：Spring Boot 由浅入深（七）：事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？
> - **第 8 篇（预告）**：Spring Boot 由浅入深（八）：@SpringBootApplication 自动装配原理——为什么加一个 Starter 就能零配置跑起来？

<!--more-->

## 一、先立总纲：记住“三道闸门”，8 个坑不用死背

手写 JDBC 事务要在每个方法里反复写 `setAutoCommit(false)`、`commit()` 和 `rollback()`，既繁琐又易漏关连接。Spring 用 `@Transactional` 把这些样板活收进了一个**内置 AOP 事务拦截器（`TransactionInterceptor`）**。

一次事务想正常回滚，必须连闯**三道闸门**：

```text
// @Transactional 生效必须依次闯过的三道闸门
外部调用 ──► [1.代理闸门] 经过代理外壳拦截，开启事务
                  ↓
            [2.异常闸门] 抛出符合回滚规则的异常，触发 rollback
                  ↓
            [3.连接与引擎闸门] 同线程共用同一数据库连接 + 引擎支持回滚
```

看懂这张图，排查就不用瞎猜：**8 大翻车现场，不过是在这三道闸门里漏了一环。**

---

## 二、按三道闸门拆解 8 大翻车现场

### 第一道闸门：没过代理壳（压根没开事务）

1. **同类 `this` 自调用（头号高频坑）**：无事务方法直接调同类里的 `this.doTx()`。正如第 5 篇所讲，`this` 指向裸对象 `target`，彻底绕过代理外壳，事务连开都没开。**修法**：优先拆到独立 Service Bean 跨类调用；强内聚时用 `ObjectProvider<Self>` 延迟取自身代理。
2. **方法修饰符踩坑（`private`、`final`、`static`）**：CGLIB 靠生成子类重写方法增强，`private`、`final`、`static` 均无法重写；JDK 动态代理更只认接口里的 `public` 方法。
   > ⚠️ **Spring Boot 3.x（Spring 6.0+）实测更新**：老教程常说“非 `public` 全失效”（那是 Spring 5.3 及以前的默认规则）；**从 Spring 6.0 起，默认 CGLIB 代理已放宽支持 `protected` 与包可见方法**。但 `private`、`final`、`static` 依旧静默失效，切回 JDK 代理后非 `public` 也会失效，因此团队一律写 **`public` 非 `final`** 最稳妥。
3. **类未被 Spring 托管**：类头忘加 `@Service`/`@Component`，或手动 `new OrderService()` 调用。不在容器内就没有代理壳。**修法**：交给容器托管并统一通过依赖注入获取。

### 第二道闸门：异常没触发回滚（开了事务却误提交）

4. **`try-catch` 悄悄吞掉异常**：拦截器靠捕获抛出的异常才吹哨回滚。若业务把异常 `catch` 住只打日志不重抛，拦截器会当成执行成功直接 `commit`！**修法**：原样重抛异常；若确需返回兜底值，在 `catch` 内手动标记回滚：`TransactionAspectSupport.currentTransactionStatus().setRollbackOnly()`。
5. **抛出受检异常未配 `rollbackFor`**：Java 异常分**非受检异常**（`RuntimeException` 及其子类与 `Error`）和**受检异常**（Checked Exception，编译期强制处理的 `IOException`、`SQLException` 等）。Spring 默认**仅对非受检异常回滚**，抛受检异常照样提交！**修法**：一律显式声明 `@Transactional(rollbackFor = Exception.class)`（注：**Spring 6.2 / Boot 3.4+** 亦支持在配置类加 `@EnableTransactionManagement(rollbackOn = RollbackOn.ALL_EXCEPTIONS)` 全局开启全异常回滚）。
6. **传播行为误设为不支持事务**：**传播行为（Propagation）** 规定嵌套调用如何衔接事务。误配 `Propagation.NOT_SUPPORTED`（挂起当前事务、无事务运行）或 `NEVER`（有事务直接报错），写库便失去事务保护。**修法**：常规写业务保持默认 `Propagation.REQUIRED`。

### 第三道闸门：脱离同连接或引擎不支持

7. **事务内新开线程写库**：Spring 靠 **`ThreadLocal`（每个线程独享的私人储物柜）** 把事务连接绑在主线程上。若在方法内 `new Thread`、`CompletableFuture.runAsync` 或调 `@Async`，子线程拿不到主线程连接，会另借自动提交连接——主线程回滚，子线程早已落盘！**修法**：同事务写库留在主线程，异步通知放到事务提交后再触发。
8. **数据库存储引擎不支持事务**：Spring 只是给数据库发 `BEGIN`/`ROLLBACK`。若 MySQL 表误用 **MyISAM** 引擎（不支持事务），发再多回滚指令也会石沉大海。**修法**：建表显式确认 `ENGINE=InnoDB`（老库迁移尤须核验）。

---

## 三、两段代码闭环：最小复现 vs 生产修法

先用一段代码集中复现线上最高发的 **4 大翻车写法（自调用、受检异常、新开线程、吞异常）**：

```java
package com.example.demo.tx;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.io.IOException;
import java.util.concurrent.CompletableFuture;

@Service
public class BadTransferService {
    private final AccountRepo accountRepo;
    public BadTransferService(AccountRepo accountRepo) { this.accountRepo = accountRepo; }

    // 翻车 1：无事务方法内 this 自调用，绕过代理壳，事务失效
    public void transferSelfCall(Long fromId, Long toId, int amt) throws IOException {
        this.doCheckedEx(fromId, toId, amt);   // ❌ 裸对象直调
    }

    // 翻车 2：抛受检异常 IOException 且未配 rollbackFor，仍会提交
    @Transactional // ❌ 默认只对 RuntimeException 和 Error 回滚
    public void doCheckedEx(Long fromId, Long toId, int amt) throws IOException {
        accountRepo.deduct(fromId, amt);       // 扣款不会被回滚！
        throw new IOException("对账单写出失败"); // 受检异常默认 commit
    }

    // 翻车 3 & 4：子线程脱离 ThreadLocal 连接 + catch 吞异常
    @Transactional(rollbackFor = Exception.class)
    public void transferAsyncAndSwallow(Long fromId, Long toId, int amt) {
        accountRepo.deduct(fromId, amt);
        // ❌ 子线程拿不到主连接，入账会独立自动提交
        CompletableFuture.runAsync(() -> accountRepo.credit(toId, amt));
        try {
            int boom = 1 / 0;                  // 模拟后续业务报错
        } catch (Exception e) {
            System.out.println("吞异常只打日志"); // ❌ 拦截器看不见异常
        }
    }
}
```

再看生产修法：**拆出独立 Bean 跨类调用、补齐 `rollbackFor = Exception.class`、同线程不吞异常**；若夹杂耗时 RPC，则用 **`TransactionTemplate`（编程式事务模板，只圈纯写库且不依赖代理）**：

```java
package com.example.demo.tx;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

// 独立事务 Bean：把扣款与入账锁在同一线程、同一事务内
@Service
class TransferTxHelper {
    private final AccountRepo accountRepo;
    public TransferTxHelper(AccountRepo accountRepo) { this.accountRepo = accountRepo; }

    // ✅ public 非 final + 全异常回滚 + 同线程执行，出错直接上抛
    @Transactional(rollbackFor = Exception.class)
    public void executeAtomic(Long fromId, Long toId, int amt) {
        accountRepo.deduct(fromId, amt);       // 共用主线程事务连接
        accountRepo.credit(toId, amt);         // 任一步报错则全部回滚
    }
}

@Service
public class GoodTransferService {
    private final TransferTxHelper txHelper;
    private final TransactionTemplate txTemplate; // 编程式事务模板

    public GoodTransferService(TransferTxHelper txHelper, TransactionTemplate txTemplate) {
        this.txHelper = txHelper;
        this.txTemplate = txTemplate;
    }

    // 修法 A（首选）：跨 Bean 调用天然经过代理外壳，提交后再发异步通知
    public void transferClean(Long fromId, Long toId, int amt) {
        txHelper.executeAtomic(fromId, toId, amt); // ✅ 走代理开启并提交
    }

    // 修法 B（控边界）：TransactionTemplate 只包写库，不把 RPC 卷进事务
    public void transferWithTemplate(Long fromId, Long toId, int amt) {
        txTemplate.executeWithoutResult(status -> {
            accountRepo.deduct(fromId, amt);   // ✅ 免疫代理与自调用坑
            accountRepo.credit(toId, amt);
        });
    }
}
```

单测在 `credit()` 故意抛异常验证：`BadTransferService` 扣款表余额凭空消失；`GoodTransferService` 两条路线均干净回滚，账户数据纹丝不动。

---

## 四、8 大翻车现场速查表

Code Review 或线上排障，对照此表 30 秒定位病灶：

| 翻车现场 | 核心根因 | 一句话修法 |
| :--- | :--- | :--- |
| 1. 同类 `this` 自调用 | 裸对象直调绕过代理壳 | 拆独立 Bean 或 `ObjectProvider` 取代理 |
| 2. `private`、`final`、`static` | 子类无法重写，JDK 代理只认 `public` | 统一声明 `public` 非 `final` |
| 3. 未托管 / 手动 `new` | 不在容器内，无代理壳 | 补 `@Service` 且走依赖注入 |
| 4. `try-catch` 吞异常 | 拦截器未见异常直接提交 | 原样重抛，或调 `setRollbackOnly()` |
| 5. 受检异常未配回滚 | 默认只回滚 `RuntimeException` 与 `Error` | 加 `rollbackFor = Exception.class` |
| 6. 传播行为配错 | `NOT_SUPPORTED` 等以无事务运行 | 常规写业务保持默认 `REQUIRED` |
| 7. 事务内新开线程 | `ThreadLocal` 不跨线程，子线程另开连接 | 写库留主线程，通知延至提交后 |
| 8. 引擎不支持事务 | MyISAM 等不响应 `ROLLBACK` | MySQL 建表显式用 `ENGINE=InnoDB` |

---

## 小结与下篇预告

把 `@Transactional` 用稳，只需守住三条工程铁律：

1. **排障盯紧三道闸门**：过代理、抛对异常、同线程且引擎支持，缺一必静默失效。
2. **养成编码肌肉记忆**：事务方法一律 `public` 跨 Bean 调用、显式加 `rollbackFor = Exception.class`，不吞异常、不在事务内起新线程写库。
3. **长方法善用 `TransactionTemplate`**：夹杂远程调用时用编程式事务只圈核心写库，既防自调用失效又避免长事务占满连接池。

> 👉 **下篇预告**：填平单层事务 8 个大坑后，实战还有更棘手的场景——**主业务下单失败必须回滚，但刚写进库的审计日志绝不能跟着一起回滚**！下一篇 **《Spring Boot 由浅入深（七）：事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？》**，带你把嵌套事务彻底玩明白！
