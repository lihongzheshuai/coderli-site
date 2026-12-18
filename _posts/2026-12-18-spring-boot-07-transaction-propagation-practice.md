---
layout: post
title: "Spring Boot 由浅入深（七）：事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？"
date: 2026-12-18 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-07-transaction-propagation-practice
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 7
tags: ["Java", "Spring", "Spring Boot", "事务传播", "数据库"]
description: "围绕下单与审计日志留痕场景，大白话讲透 Spring Boot 中 REQUIRED、REQUIRES_NEW 与 NESTED 的连接与回滚边界，拆解意外回滚异常与连接池死锁隐患及避坑方案。"
---

做订单或风控开发时，常遇上这种纠结需求：**用户下单顺带写一条审计日志；哪怕后续扣库存失败导致主单回滚，审计日志也必须留痕；反过来，万一日志表抖动报错，也不能拖垮正常下单。**

可刚贴上 `@Transactional`，翻车接踵而至：要么主单回滚把日志抹得干干净净，要么在外层 `try-catch` 兜底日志异常，提交时却突然炸出 **`UnexpectedRollbackException`（意外回滚异常）**。

解开这道结的关键，是 Spring 的**事务传播行为（Transaction Propagation，即多个事务方法互相调用时，究竟共用旧事务还是另开新事务的规则）**。本文基于最新稳定版 **Spring Boot 4.2（Spring Framework 7.1）** 规范（兼容 3.x 项目），5 分钟讲透 `REQUIRED`、`REQUIRES_NEW` 与 `NESTED` 的连接边界及生产隐患。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[Spring Boot 由浅入深（一）：大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[Spring Boot 由浅入深（二）：@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇**：[Spring Boot 由浅入深（三）：为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/)
> - **第 4 篇**：[Spring Boot 由浅入深（四）：一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/)
> - **第 5 篇**：[Spring Boot 由浅入深（五）：Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6 篇**：[Spring Boot 由浅入深（六）：为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解](https://www.coderli.com/spring-boot-06-transactional-pitfalls/)
> - **第 7 篇（本文）**：Spring Boot 由浅入深（七）：事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？
> - **第 8 篇（预告）**：Spring Boot 由浅入深（八）：@SpringBootApplication 自动装配原理——为什么加一个 Starter 就能零配置跑起来？
> - **第 9 篇（预告）**：Spring Boot 由浅入深（九）：手写一个最小自定义 Spring Boot Starter——把团队公共能力做成开箱即用依赖

<!--more-->

## 一、默认 `REQUIRED` 为何一损俱损？分清物理与逻辑事务

`@Transactional` 默认采用 **`Propagation.REQUIRED`**（外层有事务就加入，没有就新建）。Spring 内部区分**物理事务**（数据库底层真实开启的一条连接）和**逻辑事务**（每个方法各自声明的事务范围）。在 `REQUIRED` 下，外层下单与内层写日志挤进**同一条物理连接**，如同坐同一辆车：

1. **外层回滚，内层蒸发**：下单扣库存抛异常，底层连接执行 `ROLLBACK`，前面写入的审计日志一起消失。
2. **内层报错被 `catch`，外层仍爆雷**：内层抛异常退出代理时，Spring 会悄悄给共用的物理事务贴上 **`rollback-only`（仅允许回滚）** 标签。即便外层 `try-catch` 吞掉异常继续跑完，等外层执行 `commit()` 时，Spring 发现标记已变红，为防误报成功，直接抛出 `UnexpectedRollbackException` 强行整单回滚。

一张图看清三种核心传播行为的**数据库连接**与**回滚边界**：

```text
// 三种核心传播行为的物理连接与回滚边界对比
[REQUIRED]      外层下单 ──(共用 连接 1)──► 内层日志   ==> 一损俱损，内层错则标 rollback-only
[REQUIRES_NEW]  外层下单(连接 1 挂起) ──► 内层日志(新借 连接 2 独立提交) ==> 彻底隔离，互不牵连
[NESTED]        外层下单 ──(共用 连接 1 + 设 Savepoint 存档点)──► 内层发券 ==> 局部可撤，外层撤则全撤
```

---

## 二、实战破局：用 `REQUIRES_NEW` 给审计日志另开独立连接

想让审计日志与主业务彻底解绑，只需给日志方法加上 **`Propagation.REQUIRES_NEW`**。外层存在事务时，Spring 会把连接 1 **临时挂起**，再从连接池**另借连接 2** 开启独立物理事务；日志写完立刻独立提交或回滚并归还连接 2，再恢复连接 1。

> ⚠️ **衔接第 6 篇前提**：传播行为靠 AOP 代理生效，日志逻辑**必须拆成独立 Service Bean** 跨类调用，禁止在同类用 `this` 自调用。

下面用构造器注入与显式 `rollbackFor`，走通“主单回滚不丢日志、日志报错不崩主单”的双向闭环：

```java
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

// 1. 独立审计 Bean：跨类调用走代理壳，确保 REQUIRES_NEW 生效
@Service
class AuditLogService {
    private final AuditLogRepo auditLogRepo;
    public AuditLogService(AuditLogRepo auditLogRepo) { this.auditLogRepo = auditLogRepo; }

    // 挂起外层事务，新借「连接 2」独立提交；报错只回滚本条日志
    @Transactional(propagation = Propagation.REQUIRES_NEW, rollbackFor = Exception.class)
    public void recordAttempt(Long userId, String action) {
        auditLogRepo.insert(userId, action); // 独立落盘，不受主单后续异常影响
    }
}

// 2. 主下单 Bean：默认 REQUIRED，持有「连接 1」
@Service
public class OrderService {
    private final OrderRepo orderRepo;
    private final AuditLogService auditLogService;
    public OrderService(OrderRepo orderRepo, AuditLogService auditLogService) {
        this.orderRepo = orderRepo;
        this.auditLogService = auditLogService;
    }

    @Transactional(rollbackFor = Exception.class)
    public void placeOrder(Long userId, Long skuId, boolean failStock) {
        orderRepo.createPendingOrder(userId, skuId); // 写订单（连接 1 未提交）
        try {
            // 连接 1 挂起 -> 连接 2 写日志并独立提交 -> 恢复连接 1
            auditLogService.recordAttempt(userId, "ORDER:" + skuId);
        } catch (Exception ex) {
            // 日志异常仅回滚连接 2，捕获后主单仍正常提交，无 UnexpectedRollbackException
            System.err.println("审计日志降级忽略：" + ex.getMessage());
        }
        if (failStock) {
            throw new IllegalStateException("库存不足"); // 连接 1 回滚，审计日志完好留存
        }
    }
}
```

实测两条路径全部达标：`failStock = true` 时订单表干净回滚，审计日志稳稳留库；模拟日志库抛异常时，外层捕获后订单照常入库。

---

## 三、想局部回滚又不费新连接？认识 `NESTED` 保存点

换个场景：**首单顺手发一张新人券——发券失败只取消发券、主单照常提交；但如果主单付款失败回滚，刚发的券也必须收回！** 此时 `REQUIRED` 一崩全崩，`REQUIRES_NEW` 提前提交收不回来，正该 **`Propagation.NESTED`（嵌套事务）** 登场。

把它当成**打 Boss 前的手动存档点（JDBC `Savepoint`）**：它复用外层同一条连接，不向连接池多借名额，仅在进入子方法前打下 `SAVEPOINT`。子方法报错被外层 `catch` 时精准回退到存档点；而外层自己回滚时，整条连接撤销，优惠券一并收回。

```java
// 引入同上（Service、Propagation、Transactional），跨 Bean 调用确保代理生效
@Service
class CouponService {
    private final CouponRepo couponRepo;
    public CouponService(CouponRepo couponRepo) { this.couponRepo = couponRepo; }

    // NESTED：复用连接 1 并创建 JDBC Savepoint，不额外占用连接池名额
    @Transactional(propagation = Propagation.NESTED, rollbackFor = Exception.class)
    public void grantWelcomeCoupon(Long userId) {
        couponRepo.insertCoupon(userId, "NEW_USER_10"); // 报错仅回退到存档点
    }
}

@Service
public class CheckoutService {
    private final OrderRepo orderRepo;
    private final CouponService couponService;
    public CheckoutService(OrderRepo orderRepo, CouponService couponService) {
        this.orderRepo = orderRepo;
        this.couponService = couponService;
    }

    @Transactional(rollbackFor = Exception.class)
    public void checkout(Long userId, Long skuId) {
        orderRepo.createPendingOrder(userId, skuId); // 主单写入（连接 1）
        try {
            couponService.grantWelcomeCoupon(userId); // 同连接打 Savepoint
        } catch (Exception ex) {
            // 发券失败只撤发券，不标 rollback-only，主单继续提交
            System.err.println("发券局部回滚：" + ex.getMessage());
        }
        // 后续扣款抛异常时，主单与已发优惠券随连接 1 一同回滚
    }
}
```

> ⚠️ **JPA 兼容性**：`NESTED` 依赖 JDBC `Savepoint`，开箱仅支持 `DataSourceTransactionManager`（`JdbcClient`、`JdbcTemplate`、MyBatis）；Spring Data JPA / Hibernate（`JpaTransactionManager`）默认不支持，会抛 `NestedTransactionNotSupportedException`。

---

## 四、生产避坑：`REQUIRES_NEW` 两大隐形杀手与速查表

千万别把 `REQUIRES_NEW` 当万能解药！Spring 官方文档对其给出醒目警告，高并发线上最易引爆两颗雷：

1. **杀手一：连接池耗尽与假死锁（Pool-Locking）**
   外层事务“挂起”**不会归还连接**，连接 1 仍攥在当前线程手里，同时还要借连接 2，单请求峰值占 **2 条连接**。Spring Boot 默认 HikariCP 的 `maximum-pool-size` 为 **10**，一旦 10 个并发请求全握着连接 1 去等连接 2，空闲数瞬间归零，全员干等到 30 秒后满屏 `Connection is not available`！
   - **底线公式**（HikariCP 官方）：`最小连接数 = 最大并发线程数 × (单线程峰值连接数 - 1) + 1`。
   - **治本解法**：别盲目扩池，**优先把非核心日志挪到主事务外记录（或用异步事件 / MQ 落库）**，确保单线程一次只握 1 条连接。
2. **杀手二：跨连接改同一行触发行锁死锁**
   外层连接 1 改了某订单行尚未提交（正持行锁），挂起后若内层连接 2 再 `UPDATE` **同一行**，连接 2 等连接 1 放锁、连接 1 等连接 2 结束，直接触发 InnoDB 死锁。**铁律**：`REQUIRES_NEW` 内层只写独立表（如纯追加日志表），绝不回改外层加锁行。

速查表如下（Spring 共 7 种传播行为，低频项 `SUPPORTS`、`NOT_SUPPORTED`、`MANDATORY`、`NEVER` 用于特化校验或强制无事务，日常 95% 聚焦下表三者）：

| 传播行为 | 物理连接数 | 内层错且外层 `catch` | 外层回滚对内层 | 典型场景与限制 |
| :--- | :--- | :--- | :--- | :--- |
| **`REQUIRED`（默认）** | 共用 1 条 | **爆 `UnexpectedRollbackException`** | 一同回滚 | 强一致核心链路（下单 + 扣库存） |
| **`REQUIRES_NEW`** | 占 2 条 | 互不影响，外层可提交 | **不回滚** | 审计日志、风控流水（防池与行死锁） |
| **`NESTED`** | 共用 1 条（Savepoint） | 局部回退，外层可提交 | **一同回滚** | 可降级附属动作（发券）；仅 JDBC 支持 |

---

## 小结与下篇预告

写嵌套事务守住三条铁律，避开 90% 的回滚与连接池事故：

1. **三选一口诀**：同生共死 `REQUIRED`，独立留痕 `REQUIRES_NEW`，主撤子必撤、子挂主不挂选 JDBC 的 `NESTED`。
2. **代理与异常闭环**：跨 Bean 调用才生效；`REQUIRED` 靠 `catch` 救不活主事务，`REQUIRES_NEW` 与 `NESTED` 需外层 `catch` 才不冲垮主流程。
3. **敬畏 `REQUIRES_NEW` 连接开销**：挂起不还连接，严禁内层回改外层锁行，高并发优先外置或异步解耦。

> 👉 **下篇预告**：吃透 IoC、AOP 与声明式事务后，**启动类贴一行 `@SpringBootApplication`、引一个 Starter 怎么就能零配置跑起 Tomcat 和数据源？** 下一篇 **《Spring Boot 由浅入深（八）：@SpringBootApplication 自动装配原理——为什么加一个 Starter 就能零配置跑起来？》**，带你拆开自动装配黑盒！
