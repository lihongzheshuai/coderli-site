---
layout: post
title: "Java 接入 AI 架构（一）：Spring AI 核心抽象——ChatClient 流式调用与强类型结构化输出"
date: 2026-12-25 16:00 +0800
author: onecoder
comments: true
slug: java-ai-01-spring-ai-chatclient-structured-output
categories: ["Java技术研究", "Java 接入 AI 架构系列"]
series: "Java 接入 AI 架构系列"
series_order: 1
tags: ["Java", "Spring AI", "Spring Boot", "大模型", "架构设计"]
description: "Java 团队接大模型不必切 Python！基于 JDK 21/25 与 Spring AI 2.1，讲清统一模型切换、ChatClient 流式调用与 BeanOutputConverter 强类型解析。"
---

业务方刚提了“智能工单分流与自动草拟回复”需求，评审会上立刻有人问：“AI 都在 Python 生态，咱们是不是得单起一套 Python 微服务？”

先别急着引入第二套技术栈。对多数 Java 团队而言，日常要做的是**AI 应用工程**（把模型接入鉴权、权限、数据库与业务流），而非训练模型。本文基于 **JDK 21 / JDK 25 LTS** 与 **Spring Boot 4.2 + Spring AI 2.1.1 GA**（同步注明 Spring Boot 3.5 + Spring AI 1.1.x 差异），按 **“场景痛点（因） → 裸调卡点 → 核心机制（果） → 代码闭环”**，带你稳妥走通 Java 接入大模型的第一关。

> 📚 **《Java 接入 AI 架构系列》连载目录（共 3 篇）**
> - **第 1 篇（本文）**：Java 接入 AI 架构（一）：Spring AI 核心抽象——ChatClient 流式调用与强类型结构化输出
> - **第 2 篇（预告）**：Java 接入 AI 架构（二）：用 Spring AI Advisor 拦截链实现 Prompt 审计、敏感词脱敏与重试
> - **第 3 篇（预告）**：Java 接入 AI 架构（三）：Spring AI 对接本地 Tool Calling 与企业级 MCP Server 实战

<!--more-->

## 一、为什么 Java 团队不必急着切 Python？

### 1. 分清“模型底座”与“业务编排”
- **因与误区**：不少团队把 **LLM（大语言模型）** 训练和业务接入混为一谈。Python / CUDA 的主场在训练与推理引擎（如 vLLM、SGLang、Ollama）；模型一旦暴露出 HTTP 接口，上层拼的是鉴权、审计、事务与微服务治理——这正是 Java 与 Spring 生态的主场。硬切 Python，只会平白多养一套登录校验、数据源连接、监控与发布体系。

### 2. 留在 Java 后，直接手写 HTTP 调模型会卡在哪？
若直接拿 `RestClient` 或 OkHttp 裸调厂商 API，原型很快，上线必撞三堵墙：
1. **厂商协议耦合**：各家鉴权头、请求结构、错误码与流式分片格式不同，业务层硬拼 JSON，换模型就得大面积改代码；
2. **流式传输易出 Bug**：大模型吐字慢，须借助 **SSE（Server-Sent Events，服务端向客户端单向推送文本流的协议）** 边算边推，手写分片拼接与断流处理十分脆弱；
3. **自由文本难落库**：模型常在 JSON 外包一层 ` ```json ` 或 `<think>` 思考过程，手写正则截取加反序列化极易抛异常。

**果（破局抽象）**：**Spring AI** 对大模型的定位堪比 **JDBC / Spring Data** 对数据库——底层用 **`ChatModel` 契约**屏蔽厂商差异，上层用 **`ChatClient`（类似 `RestClient` 的 Fluent API 链式调用门面）** 统一收口流式输出与强类型解析。

| 维度 | 手写 HTTP 裸调 | Spring AI `ChatClient` 标准接入 |
| :--- | :--- | :--- |
| **多模型切换** | 业务硬编码各家 DTO 与鉴权头 | 依赖 `ChatModel` 抽象，改配置即可切换 |
| **流式返回** | 手动拆 SSE `data:` 行与断流状态 | 一行 `.stream().content()` 输出响应式 `Flux<String>` |
| **强类型解析** | 手拼格式要求 + 正则去噪 + 手动解析 | `.entity()` + `BeanOutputConverter` 自动生 Schema、清洗与校验重试 |
| **工程治理** | 日志、耗时与重试散落各处 | 原生接入 Micrometer 可观测性与 Advisor 拦截链 |

---

## 二、统一 `ChatModel` 抽象与多模型零入侵切换

- **因与卡点**：企业几乎不会绑定单一模型——开发常用本地 Ollama，线上主力可能是 **DeepSeek（如 DeepSeek V4.1 Flash）** 或 **阿里千问（如 Qwen4 Max / Qwen4-35B-A3B）**，出海或降级又需切到 **OpenAI（如 GPT-5.4-mini / GPT-6.2 Sol）**。如何做到换模型不改 Java 代码？
- **核心机制（果）**：
  1. **用 BOM 锁齐现代坐标**：在 Maven 引入官方 **BOM（Bill of Materials，统一锁定子模块版本的依赖清单）** `org.springframework.ai:spring-ai-bom:2.1.1`，再引 `org.springframework.ai:spring-ai-starter-model-openai`（早年 `0.8/1.0-M*` 教程里的 `spring-ai-openai-spring-boot-starter` 自 1.0 GA 已弃用，勿抄旧名）。
  2. **借 OpenAI 兼容协议改配置切厂**：DeepSeek、百炼 Qwen、vLLM、SGLang 均提供 OpenAI 兼容接口。在 **Spring AI 2.1.x（Spring Boot 4.x）** 中，只需配置 `spring.ai.openai.base-url`、`spring.ai.openai.api-key`、`spring.ai.openai.chat.model` 即可无感切换（**版本差异**：Spring AI 2.0 移除了配置键中的 `.options` 层级；存量 **Spring Boot 3.5 + Spring AI 1.1.x** 项目仍写 `spring.ai.openai.chat.options.model`）。
  3. **显式锁死模型名**：不要依赖默认模型（如 OpenAI 在 2026 年底退役 `gpt-5-mini`，Spring AI 2.1.1 才切至默认 `gpt-5.4-mini`），显式声明模型名才能防止厂商退役旧模型引发突发故障。
  4. **单服务多模型并存**：同一服务既接快模型做初筛、又接强模型做研判时，多个 `ChatModel` Bean 会让默认的单一 `ChatClient.Builder` 出现装配歧义。应注入 **`ChatClientBuilderConfigurer`** 组装多个具名 `ChatClient` Bean——相比裸调 `ChatClient.create()`，它能完整保留 Micrometer 监控与全局定制器。

---

## 三、实战闭环（一）：`ChatClient` 流式调用与强类型输出

针对最常见的两类需求：客服回复等全文生成要 6–12 秒，用户体感假死（**TTFT，首字延迟**过高）且易触发网关超时，应走 `.stream().content()` 推 SSE；工单分流结果要进数据库和分支路由，应借 **JDK 21/25 `record`** 配合 `.call().entity(...)`，由框架自动生成 **JSON Schema（约束 JSON 字段名与类型的契约说明书）** 并反序列化。

**Spring AI 2.x 的双保险开关**尤为实用：`useProviderStructuredOutput()` 把 Schema 直接透传给模型服务商原生结构化接口在推理侧强约束；`validateSchema()` 在 Java 侧二次校验，若模型漏字段或格式错乱会自动把报错喂回重试（默认最多 3 次）。

```java
@RestController
@RequestMapping("/api/tickets")
public class TicketAiController {
    private final ChatClient chatClient;

    // 注入自动装配的原型 ChatClient.Builder，统一设定默认系统提示词
    public TicketAiController(ChatClient.Builder builder) {
        this.chatClient = builder
                .defaultSystem("你是企业技术支持助手，回答保持客观、简明、可执行。")
                .build();
    }

    // 用 JDK 21/25 record 定义返回契约，自动推导为 JSON Schema
    public record TicketTriage(
            String category,   // 工单分类：BILLING / BUG / ACCOUNT
            String priority,   // 优先级：P1 / P2 / P3
            String summary,    // 一句话摘要
            List<String> tags  // 业务检索标签
    ) {}

    // 1. SSE 流式输出：边生成边推送，显著降低首字等待感与网关超时风险
    @GetMapping(value = "/reply-stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public Flux<String> streamReply(@RequestParam String question) {
        return chatClient.prompt()
                .user(u -> u.text("请为以下客户咨询草拟排查回复：{q}").param("q", question))
                .stream()   // 非阻塞流式调用
                .content(); // 逐片吐出文本块
    }

    // 2. 强类型结构化输出：直接拿可落库的 Java 对象
    @PostMapping("/triage")
    public TicketTriage triage(@RequestBody String rawTicket) {
        return chatClient.prompt()
                .user(u -> u.text("请分类并定级以下工单：\n{ticket}").param("ticket", rawTicket))
                .call()     // 反序列化需完整 JSON，必须用同步 call()
                .entity(TicketTriage.class, spec -> spec
                        .useProviderStructuredOutput() // 厂商原生 Schema 强约束
                        .validateSchema());            // 校验不通过自动携带报错重试
    }
}
```

**避坑提示**：`.entity()` **仅支持 `.call()`**，不可接在 `.stream()` 后；若接入深度思考模型，`.stream().content()` 会一并吐出思考片段，需隐藏思考过程时改用 `.stream().chatResponse()` 按元数据过滤；若需同步采集 Token 账单，改用 `.call().responseEntity(TicketTriage.class)` 即可同时拿到实体与 `ChatResponse`。

---

## 四、实战闭环（二）：`BeanOutputConverter` 底层与抗噪定制

- **因与卡点**：遇到暂不支持原生 Schema 的私有化小模型时，模型常在 JSON 外多写一句“好的，分析如下：”，导致解析直接报 `JsonParseException`。
- **底层机制（果）**：`.entity()` 底层依赖 **`BeanOutputConverter<T>`**（实现 `StructuredOutputConverter<T>`）。调用前按 `JSON Schema Draft 2020-12` 生成格式指令；调用后依次经过默认 4 步 **`ResponseTextCleaner` 清洗链**（去空白 → `ThinkingTagCleaner` 剔除 `<think>`/`<reasoning>` 思考块 → `MarkdownCodeBlockCleaner` 剥离首尾围栏 → 再去空白），再交由 Jackson `JsonMapper` 反序列化。
- **抗噪定制**：默认清洗链只剥离“紧贴全文首尾”的围栏，对夹杂自然语言寒暄的返回仍会失败。Spring AI 2.x 支持向 `BeanOutputConverter` 注入自定义 **`ResponseTextCleaner`**，保留思考块清理的同时精准截取 JSON 区块，且对泛型集合与 `.validateSchema()` 完全兼容：

```java
@Service
public class BatchTicketTriageService {
    private final ChatClient chatClient;
    // 复用上文独立的 TicketTriage 记录类，构造泛型列表转换器
    private final BeanOutputConverter<List<TicketTriage>> batchConverter;

    public BatchTicketTriageService(ChatClient.Builder builder) {
        this.chatClient = builder.build();

        // 自定义抗噪清洗器：从夹杂废话的文本中截取最外层 JSON 数组 [ ... ]
        ResponseTextCleaner extractJsonArray = text -> {
            if (text == null) return null;
            int start = text.indexOf('[');
            int end = text.lastIndexOf(']');
            return (start >= 0 && end > start) ? text.substring(start, end + 1) : text;
        };

        // 组合清洗链：先剔除推理思考标签，再截取合法 JSON 数组
        var cleaner = CompositeResponseTextCleaner.builder()
                .addCleaner(new ThinkingTagCleaner())
                .addCleaner(extractJsonArray)
                .build();

        // ParameterizedTypeReference 保留 List 泛型，第 2 参 null 复用默认 JsonMapper
        this.batchConverter = new BeanOutputConverter<>(
                new ParameterizedTypeReference<List<TicketTriage>>() {}, null, cleaner);
    }

    // 一次批量分析多条工单，返回强类型 List 并保留 Schema 校验自愈重试
    public List<TicketTriage> triageBatch(List<String> tickets) {
        return chatClient.prompt()
                .user(u -> u.text("逐条分析以下工单并返回结果数组：\n{list}")
                            .param("list", String.join("\n---\n", tickets)))
                .call()
                .entity(batchConverter, spec -> spec.validateSchema());
    }
}
```

若场景既要前端实时看进度、结束后又要转强类型对象，只需把 `batchConverter.getFormat()` 写入提示词，流式收集完 `Flux<String>` 全文后再调 `batchConverter.convert(fullText)` 即可兼得。

---

## 小结与下篇预告

Java 团队接入大模型完全无需盲目切语言，抓牢三条脉络即可稳健起步：
1. **划清边界**：算力与推理交给底层引擎，业务编排、鉴权与落库留在熟悉的 Spring 体系；
2. **统一抽象**：用 **Spring AI 2.1 GA（BOM + `spring-ai-starter-model-openai`）** 面向 `ChatModel` 与 `ChatClient` 编程，靠配置无痛切换 DeepSeek、Qwen、OpenAI 与 Ollama，并显式锁死模型名；
3. **双路兜底**：对用户展示走 `.stream().content()` 压低首字延迟；对业务落库走 `.entity()` + `BeanOutputConverter`（配合原生 Schema、自动校验重试与自定义清洗链），彻底告别脆弱的“正则抠 JSON”。

> 👉 **下篇预告**：调用通了、对象也拿稳了，但如果员工不小心把客户手机号、身份证号发给了外部大模型，或者线上需要统一做 Prompt 审计与自动重试怎么办？下一篇 **《Java 接入 AI 架构（二）：用 Spring AI Advisor 拦截链实现 Prompt 审计、敏感词脱敏与重试》**，我们把 AOP 思想搬进大模型调用链，守住企业安全合规底线！
