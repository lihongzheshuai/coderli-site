---
layout: post
title: "Spring Boot 由浅入深（九）：手写一个最小自定义 Spring Boot Starter——把团队公共能力做成开箱即用依赖"
date: 2026-12-20 11:00 +0800
author: onecoder
comments: true
slug: spring-boot-09-custom-starter-hands-on
categories: ["Java技术研究", "Spring Boot由浅入深实战系列"]
series: "Spring Boot 由浅入深实战系列"
series_order: 9
tags: ["Java", "Spring", "Spring Boot", "Starter", "工程实践"]
description: "基于 Spring Boot 4.2 手写最小脱敏 Starter：覆盖命名红线、record 配置绑定、条件让位、AutoConfiguration.imports 注册与毫秒级单测闭环。"
---

假如团队维护着十几个微服务，每个服务打日志前都要把手机号、身份证号脱敏（如 `138****5678`）。早年两种土办法都很别扭：直接复制 `MaskUtil` 到各仓库，改一次规则就得改十几处；抽成普通工具 JAR，业务方还得自己写 `@Configuration`、`@Bean` 和读取 `application.yml` 的胶水代码。

上一篇拆透了官方 Starter“查清单 → 等用户 → 按条件装配”的流水线，今天趁热打铁：基于最新稳定版 **Spring Boot 4.2（Spring Framework 7.1、JDK 21+）**，亲手打造一个最小的**日志脱敏自定义 Starter**——让业务方只需引依赖、按需配两行 `yml`，直接注入即用。

> 📚 **《Spring Boot 由浅入深实战系列》连载目录**
> - **第 1 篇**：[大白话看懂 IoC 与依赖注入（DI）——为什么告别满屏 new 对象？](https://www.coderli.com/spring-boot-01-ioc-and-di-basics/)
> - **第 2 篇**：[@Component、@Service、@Repository 与 @Bean 到底怎么选？](https://www.coderli.com/spring-boot-02-bean-registration-annotations/)
> - **第 3 篇**：[为什么官方推荐构造器注入而不是 @Autowired 字段注入？附循环依赖详解](https://www.coderli.com/spring-boot-03-constructor-injection-and-circular-dep/)
> - **第 4 篇**：[一张流程图走通 Spring Bean 完整生命周期（实例化到销毁）](https://www.coderli.com/spring-boot-04-bean-lifecycle-explained/)
> - **第 5 篇**：[Spring AOP 从入门到踩坑——JDK 动态代理 vs CGLIB 与日志切面实战](https://www.coderli.com/spring-boot-05-aop-proxy-and-practice/)
> - **第 6 篇**：[为什么 @Transactional 声明式事务经常默默失效？8 大翻车现场逐一拆解](https://www.coderli.com/spring-boot-06-transactional-pitfalls/)
> - **第 7 篇**：[事务传播行为实战——REQUIRED 与 REQUIRES_NEW 怎么避免主业务回滚带崩日志？](https://www.coderli.com/spring-boot-07-transaction-propagation-practice/)
> - **第 8 篇**：[@SpringBootApplication 自动装配原理——为什么加一个 Starter 就能零配置跑起来？](https://www.coderli.com/spring-boot-08-autoconfiguration-internals/)
> - **第 9 篇（本文）**：手写一个最小自定义 Spring Boot Starter——把团队公共能力做成开箱即用依赖
> - **第 10 篇（预告）**：一次 HTTP 请求在 Spring MVC 里经历了什么？DispatcherServlet 全流程拆解
> - **第 11 篇（预告）**：Filter、Interceptor 与 AOP 到底谁先执行？分清三者的最佳职责边界

<!--more-->

## 一、先定蓝图：命名红线与“四件套”结构

建模块前先记牢官方规矩：**自研 Starter 严禁以 `spring-boot-` 开头**（官方保留前缀，防撞名），统一命名为 **`<能力名>-spring-boot-starter`**，本文取名 `mask-spring-boot-starter`。

按 Spring Boot 4.2 官方指南，只有存在多套可选实现时才拆成 `<能力名>-spring-boot`（装配模块）与 `<能力名>-spring-boot-starter`（依赖空壳）；像团队脱敏、统一签名这类轻量组件，**合为一个 `mask-spring-boot-starter` 模块最省心**，POM 中仅需依赖核心的 `spring-boot-starter`。

最小 Starter 由四块拼图组成：

| 组成部分 | 类/文件名 | 大白话职责 |
| :--- | :--- | :--- |
| **配置映射** | `MaskProperties` | 接住 `application.yml` 参数并提供安全默认值 |
| **能力接口** | `Masker` | 暴露给业务方注入调用，方便随时自定义替换 |
| **自动装配** | `MaskAutoConfiguration` | 条件安检 + 默认 Bean 兜底，用户自定义时让路 |
| **注册清单** | `AutoConfiguration.imports` | 向 Spring Boot “递花名册”，启动时主动被发现 |

---

## 二、核心实现：`record` 接配置 + 条件注解“默认兜底、用户优先”

传统工具包难用，是因为配置靠 `@Value` 散落在各处，既没有默认值保护，也很难让业务方平滑替换实现。在现代自定义 Starter 里，我们用两项最佳实践一次解决：

- **专属前缀 + `record` 配置绑定**：配置前缀必须使用团队自有命名空间（如 `acme.mask`），**绝不占用 `spring.*`、`server.*`、`management.*` 等框架保留前缀**，防止日后升级版本冲突；用 Java **`record`（不可变数据类，启动绑定后字段只读）** 搭配 `@DefaultValue` 承接参数，既省去一堆 getter/setter，又天然线程安全。
- **布尔开关 + 缺失才装配**：Spring Boot 3.5+ 与 4.x 提供了专为布尔开关打造的 **`@ConditionalOnBooleanProperty`**（比通用 `@ConditionalOnProperty` 语义更直白），配合 `matchIfMissing = true` 做到“不配默认开、配 `false` 一键关”；在 `@Bean` 上加 **`@ConditionalOnMissingBean`**，业务方一旦自己注册 `Masker`，默认实现立刻静默退场。

下面是 `com.acme.mask.autoconfigure` 包下的核心代码（工程中按注释分置 3 个独立 `.java` 文件）：

```java
package com.acme.mask.autoconfigure;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBooleanProperty;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;
import org.springframework.context.annotation.Bean;

// 1. MaskProperties.java：绑定 acme.mask.* 配置，未配置时按 @DefaultValue 兜底
@ConfigurationProperties(prefix = "acme.mask")
public record MaskProperties(
        @DefaultValue("true") boolean enabled, // 总开关，默认开启
        @DefaultValue("*") String symbol,      // 遮罩符号，默认星号
        @DefaultValue("3") int prefixKeep,     // 保留前缀位数（如手机号前 3 位）
        @DefaultValue("4") int suffixKeep      // 保留后缀位数（如手机号后 4 位）
) {}

// 2. Masker.java：对外暴露的脱敏能力接口（方便业务方按需替换实现）
@FunctionalInterface
public interface Masker {
    String mask(String raw);
}

// 3. MaskAutoConfiguration.java：核心自动装配入口（内置 proxyBeanMethods = false）
@AutoConfiguration
@EnableConfigurationProperties(MaskProperties.class) // 激活属性绑定，切忌另加 @Component
@ConditionalOnBooleanProperty(prefix = "acme.mask", name = "enabled", matchIfMissing = true)
public class MaskAutoConfiguration {
    // 仅当业务容器无自定义 Masker 时才注册默认实现，做到“你配了我让路”
    @Bean
    @ConditionalOnMissingBean(Masker.class)
    public Masker defaultMasker(MaskProperties props) {
        return raw -> {
            // 空值或短文本直接原样返回，避免 substring 下标越界
            if (raw == null || raw.length() <= props.prefixKeep() + props.suffixKeep()) {
                return raw;
            }
            int len = raw.length() - props.prefixKeep() - props.suffixKeep();
            return raw.substring(0, props.prefixKeep()) + props.symbol().repeat(len)
                    + raw.substring(raw.length() - props.suffixKeep());
        };
    }
}
```

这里有两个新手常踩的细节：`@EnableConfigurationProperties` 已经把 `MaskProperties` 交给容器按需绑定，**千万别再额外贴 `@Component`**，否则即使关闭总开关也会被无条件加载；默认实现里的长度保护则确保空串或短昵称不会把业务日志打挂。

---

## 三、注册与接入：写进 `AutoConfiguration.imports`，告别 `spring.factories`

业务工程的 `@ComponentScan` 默认只扫自家包，扫不到外部 JAR 里的 `com.acme.mask.autoconfigure`。按上一篇原理，只需在 Starter 的 `src/main/resources/META-INF/spring/` 下建清单文件写明全限定名即可（**旧版迁移对照**：Spring Boot 2.x 的 `META-INF/spring.factories` 已在 3.0 起移除，3.x / 4.x 统一用 `AutoConfiguration.imports`）：

```text
# 1. Starter 注册清单：META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports
com.acme.mask.autoconfigure.MaskAutoConfiguration

# 2. 业务方引入依赖后，在 application.yml 按需覆盖（全不配也按默认值生效）
acme:
  mask:
    enabled: true   # 设为 false 一键关闭自动装配
    symbol: "#"     # 将默认遮罩符 * 改为 #
```

打包发到私服后，业务方在 `pom.xml` 引入 `mask-spring-boot-starter`，在任意 `@Service` 构造器注入 `Masker`，调用 `masker.mask("13812345678")` 即直接返回 `"138####5678"`，一行胶水代码都不用写。

---

## 四、毫秒级自测与上线前 3 个必避深坑

验证 Starter 无需反复 `mvn install` 再起 Tomcat。Spring Boot 内置的 **`ApplicationContextRunner`（轻量上下文测试运行器）** 可在几百毫秒内把“属性覆盖、开关关闭、用户自定义让路”全测通：

```java
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

import static org.assertj.core.api.Assertions.assertThat;

class MaskAutoConfigurationTests {

    // 绑定待测自动装配类，每次 run() 独立创建轻量容器
    private final ApplicationContextRunner contextRunner = new ApplicationContextRunner()
            .withConfiguration(AutoConfigurations.of(MaskAutoConfiguration.class));

    @Test
    void shouldBindCustomSymbolAndRespectBackOff() {
        // 1. 验证 yml 覆盖 symbol 后生效，13812345678 脱敏为 138####5678
        contextRunner.withPropertyValues("acme.mask.symbol=#")
                .run(ctx -> {
                    assertThat(ctx).hasSingleBean(Masker.class);
                    assertThat(ctx.getBean(Masker.class).mask("13812345678"))
                            .isEqualTo("138####5678");
                });

        // 2. 验证总开关关闭后，容器不注册 Masker
        contextRunner.withPropertyValues("acme.mask.enabled=false")
                .run(ctx -> assertThat(ctx).doesNotHaveBean(Masker.class));

        // 3. 验证业务自定义 Masker 后，默认 Bean 自动让路
        contextRunner.withBean("customMasker", Masker.class, () -> raw -> "[REDACTED]")
                .run(ctx -> {
                    assertThat(ctx).hasSingleBean(Masker.class);
                    assertThat(ctx.getBean(Masker.class).mask("13812345678"))
                            .isEqualTo("[REDACTED]");
                });
    }
}
```

三条断言全绿后，推向团队前再核对这 **3 个实战细节**：

1. **绝不让装配类被 `@ComponentScan` 扫到**：`MaskAutoConfiguration` 须放在独立 Starter 包、仅靠 `.imports` 加载；一旦落入业务扫描路径会提前注册，导致 `@ConditionalOnMissingBean` 让位失灵。
2. **配好配置元数据处理器**：在编译插件引入 `spring-boot-configuration-processor`，自动生成 `META-INF/spring-configuration-metadata.json`（`record` 在类 Javadoc 用 `@param` 写说明），让业务方敲 `acme.mask.` 时拥有 IDE 自动补全。
3. **非必需依赖标 `<optional>true</optional>`**：多组件适配（如同时支持本地与 Redis 限流）时，将可选驱动标为 optional 并配 `@ConditionalOnClass`，防依赖污染。

---

## 小结与下篇预告

把团队公共能力做成标准 Starter，核心就三步闭环：

1. **守规范**：命名用 `<能力名>-spring-boot-starter`（禁 `spring-boot-` 前缀），独立配置前缀配 Java `record` 绑定。
2. **做让位**：`@AutoConfiguration` + `@ConditionalOnBooleanProperty` + `@ConditionalOnMissingBean` 管好默认兜底，用 `AutoConfiguration.imports` 注册。
3. **跑闭环**：用 `ApplicationContextRunner` 毫秒级覆盖全分支，补上 `configuration-processor` 提升配置体验。

> 👉 **下篇预告**：Spring 核心底座已全部打通！下一篇正式切入 Web 实战——敬请期待 **《Spring Boot 由浅入深（十）：一次 HTTP 请求在 Spring MVC 里经历了什么？DispatcherServlet 全流程拆解》**！
