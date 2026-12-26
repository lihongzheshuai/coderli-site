---
layout: post
title: "Spring Boot 由浅入深（十五）：Spring Cache 整合 Redis 实战——@Cacheable 用法与缓存穿透/击穿/雪崩入门防线"
date: 2026-12-26 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-15-cache-redis-defenses
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 15
tags: ["Java", "Spring", "Spring Boot", "Redis", "缓存"]
description: "基于 Spring Boot 4.2 实战 Spring Cache 整合 Redis，拆解 Jackson 3 序列化避坑、TTL 随机打散防雪崩、空值防穿透、sync=true 防击穿与更新删缓存一致性策略。"
---

上一篇理顺了后台定时任务，可白天大促一来，读流量又成了瓶颈：上万用户反复刷同一爆款商品，MySQL CPU 瞬间飙红，接口从 20ms 拖到 2 秒。

手写 `RedisTemplate` 的“查缓存 → 判空 → 查库 → 回写 → 改库删缓存”样板代码既啰嗦又易漏删。本文基于 **Spring Boot 4.2（4.2.1 GA，Spring Framework 7.1、Spring Data Redis 4.2、Jackson 3、JDK 21+）**，用 Spring Cache 3 分钟接入 Redis，并一次打通**序列化避坑、穿透/击穿/雪崩防线与更新删缓存一致性**。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1–5 篇**：[1 IoC与DI](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/) · [2 Bean注册](https://www.coderli.com/spring-boot-02-bean-registration-annotations/) · [3 构造器注入](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/) · [4 生命周期](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/) · [5 AOP代理](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6–10 篇**：[6 事务失效](https://www.coderli.com/spring-boot-06-transactional-pitfalls/) · [7 传播行为](https://www.coderli.com/spring-boot-07-transaction-propagation-practice/) · [8 自动装配](https://www.coderli.com/spring-boot-08-autoconfiguration-internals/) · [9 自定义Starter](https://www.coderli.com/spring-boot-09-custom-starter-hands-on/) · [10 MVC流程](https://www.coderli.com/spring-boot-10-spring-mvc-request-lifecycle/)
> - **第 11–14 篇**：[11 Filter/Interceptor/AOP](https://www.coderli.com/spring-boot-11-filter-interceptor-aop-order/) · [12 参数校验与全局异常](https://www.coderli.com/spring-boot-12-validation-and-global-exception/) · [13 @Async与线程池](https://www.coderli.com/spring-boot-13-async-and-threadpool/) · [14 @Scheduled与分布式锁](https://www.coderli.com/spring-boot-14-scheduled-and-distributed-lock/)
> - **第 15 篇（本文）**：Spring Cache 整合 Redis 实战——@Cacheable 用法与缓存穿透/击穿/雪崩入门防线
> - **第 16 篇（预告）**：Spring Event 进程内事件驱动——用 ApplicationEventPublisher 优雅解耦核心主流程
> - **第 17 篇（预告）**：多环境配置管理（Profile）、@ConfigurationProperties 绑定与配置安全规范

<!--more-->

## 一、3 分钟接入 Redis 缓存，先绕开默认配置的 2 颗雷

缓存好比前台桌面的**高频通讯录**：查热销商品先翻内存（Redis），翻不到才跑档案室（MySQL）查库并抄一份回来。**Spring Cache（声明式缓存抽象）**基于第 5 篇讲的 AOP 代理，引入 `spring-boot-starter-cache` 与 `spring-boot-starter-data-redis`，配好 `spring.data.redis.*`（Boot 2 旧前缀 `spring.redis.*` 已废弃）和 `spring.cache.type: redis`，贴上 `@EnableCaching` 就能跑。

但**切忌直接用默认配置上线**，`RedisCacheConfiguration.defaultCacheConfig()` 藏着 2 颗雷：

1. **默认 JDK 二进制序列化**：Value 默认走 `JdkSerializationRedisSerializer`，存进 Redis 全是 `\xac\xed` 乱码且强迫类实现 `Serializable`。Boot 4.2 / Spring Data Redis 4.2 已全面切到 **Jackson 3（`tools.jackson.*`）**，请用新版 **`GenericJacksonJsonRedisSerializer`**（旧版 Jackson 2 的 `GenericJackson2JsonRedisSerializer` 已废弃）——它原生支持 `LocalDateTime` 无需再配 `JavaTimeModule`，但默认关闭类型信息，须用 `BasicPolymorphicTypeValidator` 仅放行自家 DTO 包；若是 Java `record` 等 `final` 类型，直接配强类型 `JacksonJsonRedisSerializer<>(ProductDTO.class)` 更干净，免得反序列化成 `Map`。
2. **默认永不过期（`Duration.ZERO`）**：缓存只增不减迟早撑爆内存；若全部配死同一个固定 TTL，批量预热后整点同时失效又会诱发雪崩。

下面用 Boot 4 模块化后的 **`RedisCacheManagerBuilderCustomizer`**（包名已迁至 `org.springframework.boot.cache.autoconfigure`），在不丢掉 Boot 自动装配的前提下，一次配齐 **JSON 序列化、TTL 随机打散与事务提交后再删缓存**：

```java
import java.time.Duration;
import java.util.concurrent.ThreadLocalRandom;
import org.springframework.boot.cache.autoconfigure.RedisCacheManagerBuilderCustomizer;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.context.annotation.*;
import org.springframework.data.redis.cache.*;
import org.springframework.data.redis.serializer.*;
import org.springframework.data.redis.serializer.RedisSerializationContext.SerializationPair;
import tools.jackson.databind.jsontype.BasicPolymorphicTypeValidator;

@Configuration(proxyBeanMethods = false)
@EnableCaching // 1. 开启 Spring Cache 注解扫描与 AOP 拦截
public class RedisCacheConfig {
    @Bean
    public RedisCacheManagerBuilderCustomizer redisCacheCustomizer() {
        // 2. Jackson 3 通用 JSON 序列化：仅放行自家 DTO 包白名单，兼顾类型还原与安全
        var ptv = BasicPolymorphicTypeValidator.builder()
                .allowIfSubType("com.example.shop.dto.").build();
        var genericJson = GenericJacksonJsonRedisSerializer.builder()
                .enableDefaultTyping(ptv).build();
        // 3. 全局默认：保留空值缓存防穿透 + 30 分钟叠加 0~300 秒随机抖动防雪崩
        RedisCacheConfiguration defaults = RedisCacheConfiguration.defaultCacheConfig()
                .entryTtl(jitterTtl(Duration.ofMinutes(30), 300))
                .serializeKeysWith(SerializationPair.fromSerializer(new StringRedisSerializer()))
                .serializeValuesWith(SerializationPair.fromSerializer(genericJson));
        // 4. 商品缓存按具体类型序列化（完美支持 record），10 分钟 + 0~120 秒随机抖动
        RedisCacheConfiguration productCfg = defaults
                .entryTtl(jitterTtl(Duration.ofMinutes(10), 120))
                .serializeValuesWith(SerializationPair.fromSerializer(
                        new JacksonJsonRedisSerializer<>(ProductDTO.class)));
        return builder -> builder.cacheDefaults(defaults)
                .transactionAware() // 5. 事务提交后再执行写/删缓存，避免回滚误删
                .withCacheConfiguration("product", productCfg);
    }
    // 6. 原生 TtlFunction：每次写入动态计算随机 TTL，实现错峰过期
    private RedisCacheWriter.TtlFunction jitterTtl(Duration base, long maxJitterSec) {
        return (k, v) -> base.plusSeconds(ThreadLocalRandom.current().nextLong(maxJitterSec));
    }
}
```

落地后，Redis 里的 Key 为清晰可读的 `product::1001`（默认用双冒号拼接 `cacheNames` 与 `key`，想改单冒号可链式加 `.computePrefixWith(name -> name + ":")`），Value 是标准 JSON，TTL 错峰落在 `10~12 分钟` 内。用 `Customizer` 而不是自己手写整个 `RedisCacheManager` Bean，还能完整保留 Spring Boot 自动装配的监控指标与连接管理能力。

---

## 二、穿透、击穿、雪崩：用 Spring Cache 搭 3 道入门防线

| 缓存故障 | 大白话场景 | Spring Cache + Redis 入门防线 |
| :--- | :--- | :--- |
| **缓存穿透** | 查 `id = -1` 等库里压根没有的 Key，缓存和库双双扑空 | ① `condition` 拦截非法入参；② **保留缓存空值**（别乱调 `disableCachingNullValues()`）占位；恶意海量假 Key 再前置**布隆过滤器** |
| **缓存击穿** | **单个超级热点 Key** 过期瞬间，几千并发同时查库 | 加 **`sync = true`** 同机互斥回源（只放 1 线程查库，其余等待）；超大并发多副本热点再加分布式锁或逻辑过期 |
| **缓存雪崩** | **大批 Key 同时过期**或 Redis 整体故障 | 用 `TtlFunction` 叠加**随机 TTL 抖动**错峰过期；Redis 侧配主从/哨兵高可用与接口降级 |

把三道防线和写后删缓存落进商品服务，只需下面二十多行代码：

```java
import org.slf4j.*;
import org.springframework.cache.annotation.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ProductCacheService {
    private static final Logger log = LoggerFactory.getLogger(ProductCacheService.class);
    private final ProductRepository productRepository; // 构造器注入（见系列第 3 篇）
    public ProductCacheService(ProductRepository productRepository) {
        this.productRepository = productRepository;
    }
    // 1. 读商品：condition 挡非法 ID；允许缓存 null 防穿透；sync=true 同机互斥防击穿
    @Cacheable(cacheNames = "product", key = "#id",
            condition = "#id != null && #id > 0", sync = true)
    public ProductDTO getProductById(Long id) {
        log.info("【缓存未命中】回源查库 id={}", id);
        return productRepository.findDtoById(id).orElse(null); // 查无结果写入空值占位
    }
    // 2. 改价格：先更库，再靠 transactionAware() 在事务提交后删缓存
    @Transactional(rollbackFor = Exception.class)
    @CacheEvict(cacheNames = "product", key = "#cmd.id()")
    public void updatePrice(UpdatePriceCommand cmd) {
        productRepository.updatePrice(cmd.id(), cmd.newPrice());
        log.info("【改价完成】事务提交后将清理 key=product::{}", cmd.id());
    }
}
```

**实测闭环**：50 线程并发查 `getProductById(1001L)`，日志仅出现 **1 次**查库，其余 49 线程直接复用缓存；连查不存在的 `999999L`，仅首次回源，后续命中 Redis 空值占位（Spring Data Redis 内置 `NullValue` 专用短路径）；一旦新增或改价，`@CacheEvict` 立即清掉旧占位。

使用 `sync = true` 牢记 2 点：**① 不能和 `unless` 同时使用**（框架会直接报错），入参过滤放 `condition`；**② 它是单机本地锁**，4 个副本最多同时放行 4 次回源，常规并发够用，秒杀级热点再上分布式锁。

---

## 三、更新数据时怎么保一致？为什么选“先更库，再删缓存”

数据变更时，新手常纠结用 `@CachePut` 改缓存还是 `@CacheEvict` 删缓存、先删还是后删？拆开时序就清楚了：

1. **优先删缓存而非改缓存**：并发改价（A 改 100、B 改 80）遇网络抖动，可能出现“库落 80、缓存后写 100”的长期脏数据；直接删掉、等下次读按需回填（**Cache-Aside 旁路缓存模式**），既免去并发写乱序，也不为冷数据白白算缓存。
2. **先更新数据库，再删除缓存**：若先删缓存，在写库空窗期里任意并发读都会把旧值重新填进缓存，脏数据会赖到 TTL 过期。先更库、再借 `.transactionAware()` 等**事务提交后再删缓存**，可挡住未提交脏回填与回滚误删，偶发极端并发不一致靠随机 TTL 兜底自愈。
3. **三个落地避坑**：① 核心数据删缓存偶发失败可走异步重试或订阅数据库 Binlog 补偿；② 谨慎使用 `@CacheEvict(allEntries = true)` 清空整个大缓存分区，避免一次性大面积回源抖动；③ **严禁同类内部 `this.getProductById(id)` 自调用**——跟第 5、6 篇讲的 AOP / `@Transactional` 一样，自调用绕过代理会让缓存注解静默失效！

---

## 小结与下篇预告

1. **先排默认雷再上线**：Boot 4.2 用 `RedisCacheManagerBuilderCustomizer` 换掉 JDK 序列化为 Jackson 3 JSON 序列化，并用 `TtlFunction` 随机打散 TTL。
2. **三道入门防线各司其职**：`condition` + 缓存空值防穿透、`sync = true` 防单机击穿、随机 TTL + 高可用防雪崩。
3. **写操作守住一致性**：默认走 **Cache-Aside（先更库、事务提交后删缓存）**，配 `.transactionAware()` 并杜绝 `this` 自调用。

> 👉 **下篇预告**：高频读靠缓存扛住了，可“下单成功后还要发短信、加积分、记日志”把主流程越写越臃肿怎么办？下一篇 **《Spring Boot 由浅入深（十六）：Spring Event 进程内事件驱动——用 ApplicationEventPublisher 优雅解耦核心主流程》**，带你优雅拆解主副流程！
