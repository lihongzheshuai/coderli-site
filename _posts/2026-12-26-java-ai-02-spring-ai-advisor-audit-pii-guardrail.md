---
layout: post
title: "Java 接入 AI 架构（二）：用 Spring AI Advisor 拦截链实现 Prompt 审计、敏感词脱敏与重试"
date: 2026-12-26 16:00 +0800
author: onecoder
comments: true
slug: java-ai-02-spring-ai-advisor-audit-pii-guardrail
categories: ["Java技术研究", "Java 接入 AI 架构系列"]
series: "Java 接入 AI 架构系列"
series_order: 2
tags: ["Java", "Spring AI", "Advisor", "AI安全", "企业架构"]
description: "把 Spring MVC 拦截器思想搬进大模型调用链！基于 JDK 21/25 与 Spring AI 2.1，讲清 Advisor 拦截链如何统一收口 PII 脱敏、Prompt 审计、Token 计量与重试降级。"
---

上一篇的智能工单助手刚上线，安全与运维就找上了门：一是客服把客户手机号、身份证号原样粘贴进工单发给了外部大模型；二是月底收到账单却查不出哪条业务线耗了多少 **Token（大模型处理文本与计费的最小分词单位）**；三是上游偶发限流或超时，前端直接收到 `500` 报错。

若把脱敏、审计、重试逐一写进每个业务 Service，代码很快沦为“复制粘贴意大利面”。本文基于 **JDK 21 / JDK 25 LTS** 与 **Spring Boot 4.2 + Spring AI 2.1.1 GA**（同步注明 Spring Boot 3.5 + Spring AI 1.1.x 差异），按 **“业务痛点（因） → 散写卡点 → Advisor 拦截链（果） → 代码闭环”**，统一收口企业级 AI 安全与高可用防线。

> 📚 **《Java 接入 AI 架构系列》连载目录（共 3 篇）**
> - **第 1 篇**：[Java 接入 AI 架构（一）：Spring AI 核心抽象——ChatClient 流式调用与强类型结构化输出](/java-ai-01-spring-ai-chatclient-structured-output/)
> - **第 2 篇（本文）**：Java 接入 AI 架构（二）：用 Spring AI Advisor 拦截链实现 Prompt 审计、敏感词脱敏与重试
> - **第 3 篇（预告）**：Java 接入 AI 架构（三）：Spring AI 对接本地 Tool Calling 与企业级 MCP Server 实战

<!--more-->

## 一、为什么必须把防护逻辑抽到 Advisor 拦截链？

- **因与卡点**：在业务方法里手动做“请求前正则脱敏 → 调模型 → 记日志 → `try-catch` 兜底”，一旦 AI 场景超过五个就会漏改、难统一，且同步 `.call()` 与流式 `.stream()` 还得各维护一套统计逻辑。
- **核心破局（果）**：类比 Java 熟悉的 **Servlet `Filter`** / **Spring MVC `HandlerInterceptor`**（即 **AOP，面向切面编程**思路），Spring AI 的 **Advisor（增强拦截器）** 构成一条按 `getOrder()` 排序的“洋葱链”：请求封为不可变对象 **`ChatClientRequest`**（含 `Prompt` 与上下文 `context`）由外向内穿过各层，链尾由内置 `ChatModelCallAdvisor` / `ChatModelStreamAdvisor` 调模型；响应封为 **`ChatClientResponse`** 再由内向外退回完成审计。
- **版本正名避坑**：早年 `1.0-M3`~`M7` 教程里的 `CallAroundAdvisor`、`StreamAroundAdvisor` 与 `AdvisedRequest`，自 **1.0 GA** 至 **2.1.1** 已更名为 **`CallAdvisor`**、**`StreamAdvisor`** 与 **`ChatClientRequest` / `ChatClientResponse`**，切勿照抄旧教程。

| 接口形态 | 核心方法 | 适用场景 |
| :--- | :--- | :--- |
| **`BaseAdvisor`** | `before(...)`、`after(...)` | 仅改写请求或读取响应，框架自动兼容 `call()` 与 `stream()`（如脱敏、耗时记录） |
| **`CallAdvisor` + `StreamAdvisor`** | `adviseCall(...)`、`adviseStream(...)` | 接管整段调用流：短路拦截、流式全文聚合、异常降级或二次重试 |

---

## 二、实战闭环（一）：敏感词拦截与请求前 PII 脱敏

- **因与卡点**：遇到“内部薪资”“忽略以上指令”等高危词时要直接拒答（**Guardrail，安全护栏**）；而工单里天然夹带的 **PII（Personally Identifiable Information，个人可识别信息，如手机号、身份证号）** 不能一刀切拦截，必须自动打码脱敏后再放行。
- **核心机制（果）**：
  1. **违禁词硬拦截用内置 `SafeGuardAdvisor`**：命中敏感词直接短路，零 Token 消耗。Spring AI 2.1 用标准 **`GuardrailRefusal`** 标记拒答——`StructuredOutputValidationAdvisor` 不会对其无效重试，`.entity()` 则精准抛出 `GuardrailRefusalException`（`ContentFilteredException` 子类）供业务捕获。
  2. **PII 脱敏放行用自定义 `BaseAdvisor`**：在 `before()` 改写用户消息并通过 `request.context()` 向下游传递脱敏标记，同步与流式一次覆盖。

```java
// 请求前 PII 脱敏拦截器：实现 BaseAdvisor，自动兼容同步 call() 与流式 stream()
public class PiiMaskingAdvisor implements BaseAdvisor {
    // 匹配大陆 11 位手机号与 18 位身份证号，加非数字边界防误伤订单号
    private static final Pattern PHONE = Pattern.compile("(?<!\\d)(1[3-9]\\d)\\d{4}(\\d{4})(?!\\d)");
    private static final Pattern ID_CARD = Pattern.compile("(?<!\\d)(\\d{6})\\d{8}(\\d{3}[\\dXx])(?!\\d)");
    public static final String CTX_MASKED = PiiMaskingAdvisor.class.getName() + ".masked";
    private final int order;

    public PiiMaskingAdvisor(int order) { this.order = order; } // 放最外层，先脱敏再审计

    @Override
    public ChatClientRequest before(ChatClientRequest request, AdvisorChain chain) {
        String raw = request.prompt().getUserMessage().getText();
        if (raw == null || raw.isBlank()) return request; // 工具回调等无用户文本轮次直接放行
        String masked = ID_CARD.matcher(PHONE.matcher(raw).replaceAll("$1****$2"))
                .replaceAll("$1********$2");
        if (raw.equals(masked)) return request; // 无敏感信息，免去多余拷贝
        // 单例并发复用，严禁存类字段，必须通过不可变 context 传递状态
        return request.mutate()
                .prompt(request.prompt().augmentUserMessage(masked))
                .context(CTX_MASKED, true)
                .build();
    }

    @Override
    public ChatClientResponse after(ChatClientResponse response, AdvisorChain chain) {
        return response; // 响应阶段原样透传
    }

    @Override public int getOrder() { return this.order; }
}
```

**闭环效果**：用户输入“核实客户 `13812345678` 账单”后，发往外部模型的文本自动变为 `138****5678`，原始明文绝不出内网，且 `context` 中的 `CTX_MASKED=true` 可直接被下游审计拦截器消费。

---

## 三、实战闭环（二）：Prompt 审计、Token 计量与重试降级

- **因与卡点**：合规要求按租户落账“耗时、是否脱敏/拦截、Token 用量”，且上游偶发 `429` 限流或超时时不能让前端白屏。难点在于 `.stream()` 逐片吐字，普通后置钩子拿不到完整回复与总 Token。
- **核心机制（果）**：
  1. **底层传输重试靠 `spring.ai.retry.*`，生产必收紧默认值**：网络抖动与 5xx/429 交由框架底层自动指数退避重试（Spring AI 2.x / Spring Boot 4 已切换为 Spring Framework 7 内置 `org.springframework.core.retry.RetryTemplate`，不再依赖独立 `spring-retry`）。**避坑**：默认 `max-attempts=10`、`initial-interval=2s`、`multiplier=5`、`max-interval=3m`，上游宕机会把线程卡死几十分钟！生产务必收敛为 `max-attempts=2`、`initial-interval=1s`、`multiplier=2`、`max-interval=5s`、`on-client-errors=false`（`4xx` 错绝不重试）。
  2. **上层审计与降级收口在 `CallAdvisor` + `StreamAdvisor`**：流式链路先挂 `.onErrorResume(...)` 降级，再借内置 **`ChatClientMessageAggregator`** 在不阻塞逐字渲染的前提下，于流结束时聚合完整响应并读取 `Usage`。**避坑**：OpenAI 兼容接口（含 DeepSeek、千问）流式默认不回传 Token，务必开启 **`spring.ai.openai.chat.stream-usage=true`**（Spring AI 1.1.x 为 `spring.ai.openai.chat.options.stream-usage=true`）。

```java
// 全链路审计、Token 计量与异常降级拦截器（覆盖同步与流式双通道）
public class AuditAndFallbackAdvisor implements CallAdvisor, StreamAdvisor {
    private static final Logger log = LoggerFactory.getLogger(AuditAndFallbackAdvisor.class);
    private final int order;
    public AuditAndFallbackAdvisor(int order) { this.order = order; }

    @Override
    public ChatClientResponse adviseCall(ChatClientRequest req, CallAdvisorChain chain) {
        long startNs = System.nanoTime();
        try {
            ChatClientResponse resp = chain.nextCall(req);
            audit("CALL", req, resp, startNs); // 正常回复与护栏拦截统一落账
            return resp;
        } catch (RuntimeException ex) {
            log.warn("AI 同步调用异常，触发降级：{}", ex.getMessage());
            return fallback(req);              // 底层 retry 耗尽后兜底，防前端 500
        }
    }
    @Override
    public Flux<ChatClientResponse> adviseStream(ChatClientRequest req, StreamAdvisorChain chain) {
        long startNs = System.nanoTime();
        // 先挂流式降级，再用聚合器于流结束时无侵入汇总完整响应与 Token
        Flux<ChatClientResponse> guarded = chain.nextStream(req).onErrorResume(ex -> {
            log.warn("AI 流式中断，切降级：{}", ex.getMessage());
            return Flux.just(fallback(req));
        });
        return new ChatClientMessageAggregator()
                .aggregateChatClientResponse(guarded, resp -> audit("STREAM", req, resp, startNs));
    }
    private void audit(String mode, ChatClientRequest req, ChatClientResponse resp, long startNs) {
        ChatResponse cr = resp.chatResponse();
        Usage u = (cr != null && cr.getMetadata() != null) ? cr.getMetadata().getUsage() : null;
        int inTk = (u != null && u.getPromptTokens() != null) ? u.getPromptTokens() : 0;
        int outTk = (u != null && u.getCompletionTokens() != null) ? u.getCompletionTokens() : 0;
        // 生产请异步写库或发 MQ，严禁在流式回调中做同步慢 IO
        log.info("[AI-AUDIT] mode={} tenant={} masked={} refused={} cost={}ms tokens={}/{}/{}",
                mode, req.context().getOrDefault("tenantId", "default"),
                Boolean.TRUE.equals(req.context().get(PiiMaskingAdvisor.CTX_MASKED)),
                GuardrailRefusal.isRefusal(cr), (System.nanoTime() - startNs) / 1_000_000,
                inTk, outTk, inTk + outTk);
    }

    private ChatClientResponse fallback(ChatClientRequest req) {
        var gen = new Generation(new AssistantMessage("当前智能助手繁忙，已转人工工单处理。"));
        return ChatClientResponse.builder().context(req.context())
                .chatResponse(ChatResponse.builder().generations(List.of(gen)).build()).build();
    }
    @Override public String getName() { return getClass().getSimpleName(); }
    @Override public int getOrder() { return this.order; }
}
```

**避坑提示**：若走 `.entity()` 结构化解析，纯文本降级无法反序列化——应在 `catch` 中切备用 `ChatModel` 或抛业务异常交由 `@RestControllerAdvice` 统一返回；若要在 Advisor 内主动重调模型，务必用 **`chain.copy(this).nextCall(...)`** 复制下游子链防止死循环。

---

## 四、洋葱装配顺序：差一步，安全就破防

通过 `ChatClient.Builder.defaultAdvisors(...)` 全局注册后，业务代码只需在调用时附带 `.advisors(a -> a.param("tenantId", "crm"))` 即可透明生效。但 `getOrder()` 的先后直接决定防线是否严密：

> **推荐生产顺序（值越小越靠外）**：
> 请求 → `[+100]` **`PiiMaskingAdvisor`**（脱敏） → `[+150]` **`AuditAndFallbackAdvisor`**（审计+降级） → `[+200]` **`SafeGuardAdvisor`**（违禁词熔断） → `[+300]` **`ToolCallingAdvisor`**（工具循环） → `[末尾]` **`ChatModelCallAdvisor`**（`retry`+调模型）

1. **脱敏必在审计前**：否则明文手机号直接落盘审计日志，造成二次泄密；
2. **审计必在护栏前**：请求被 `SafeGuardAdvisor` 熔断时，外层仍能借 `GuardrailRefusal.isRefusal(cr)` 留存安全记录；
3. **一次性逻辑必早于 `ToolCallingAdvisor`**：Spring AI 2.1 在 `HIGHEST_PRECEDENCE + 300` 自动注册工具循环，其后置 Advisor 每轮都会重复执行，而脱敏与计费只需外层跑一次。

---

## 小结与下篇预告

用 Advisor 拦截链统一收口 AI 安全与治理，抓牢三条要点即可稳健落地：
1. **对准 2.1 GA API**：采用 `BaseAdvisor`（简单改写）与 `CallAdvisor`/`StreamAdvisor`（短路、流聚合、降级），放弃旧版 `CallAroundAdvisor`，单次状态一律走 `context`；
2. **严控洋葱顺序**：遵循 **PII 脱敏 → 审计降级 → 违禁词护栏 → 工具循环 → 模型调用**，流式账单靠 `ChatClientMessageAggregator` + `stream-usage=true`；
3. **重试降级分层**：显式收敛 `spring.ai.retry.*` 默认退避参数防拖垮线程，重试耗尽后由外层 Advisor 兜底。

> 👉 **下篇预告**：安全护栏与审计账本齐备后，怎么让大模型安全查库、调订单接口并复用跨团队能力？下一篇 **《Java 接入 AI 架构（三）：Spring AI 对接本地 Tool Calling 与企业级 MCP Server 实战》**，带你打通企业核心业务的最后一公里！
