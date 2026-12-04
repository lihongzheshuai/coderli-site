---
layout: post
title: "彻底讲透 MCP（Model Context Protocol）：从 JSON-RPC 传输架构到企业级安全 MCP Server 落地实战"
date: 2026-12-04 10:00 +0800
author: onecoder
comments: true
slug: mcp-model-context-protocol-architecture-and-server-guide
categories: ["AI工程", "Agent架构"]
tags: ["AI", "MCP", "Agent", "LLM", "AI工程"]
description: "深度拆解 MCP 2026-07-28 规范：从三层架构、三大原语、Streamable HTTP 无状态演进到 OAuth 2.1 与 Python SDK v2 安全实战。"
---

企业级 AI Agent 真正进入生产环境后，团队最先撞上的往往不是模型推理能力天花板，而是失控的**工具集成泥潭**：研发部门用的 AI IDE 需要一套插件规范，客服与风控编排引擎（LangGraph / Spring AI / 自研工作流）又维护着另一套 Function Calling 胶水代码，而背后对接的 Jira、GitLab、PostgreSQL、Grafana 与核心订单网关各自有着不同的鉴权方式与限流规则。一旦模型接口升级或内部权限收紧，整条链路就会大面积雪崩。

更致命的隐患藏在上线之后：不少团队沿用早期 `HTTP+SSE` 或带状态会话模式草草暴露内网 MCP Server，结果一挂到 Kubernetes 负载均衡后面就频繁报 `Session not found`，甚至因为未做 `Host`/`Origin` 校验或直接透传上游 JWT 引发 DNS Rebinding 与越权访问事故。本文基于最新正式发布的 **MCP `2026-07-28` 协议规范**与 **官方 Python SDK v2（`MCPServer`）**，从三层架构、三大原语与 JSON-RPC 2.0 报文讲起，彻底拆解传输层从 `stdio` 到无状态 `Streamable HTTP` 的演进逻辑，并给出可直接落地的企业级 OAuth 2.1 + 最小权限隔离 MCP Server 完整实战代码与部署配置。

<!--more-->

## 一、破局 $M \times N$ 集成泥潭：为什么 MCP 成为 AI 生态的 USB-C 标准

### 1.1 从 $M \times N$ 胶水代码到 $M + N$ 标准化总线

在 MCP（Model Context Protocol）普及之前，如果一家企业有 $M$ 个大模型应用入口（如 AI 编程助手、运维值班 Agent、数据分析 Copilot）和 $N$ 个内部数据源/业务系统，工程团队就必须维护 $M \times N$ 套定制连接器。每新增一个数据库或工单系统，所有 Agent 宿主都要重复编写参数 Schema、鉴权刷新、重试容错与审计埋点。

MCP 的核心价值与硬件领域的 **USB-C 接口**高度一致：它不关心两端跑的是哪家模型（Claude、GPT、Gemini 或私有化部署的 Qwen/DeepSeek），也不关心后端是 MySQL、Kafka 还是 ERP，只在“LLM 应用”与“外部上下文/能力提供方”之间定义了一套**基于 JSON-RPC 2.0 的开放通信契约**。接入成本由此从 $M \times N$ 坍缩为 $M + N$——任何业务系统只需实现一次 MCP Server，即可被所有兼容 MCP 的 Host 复用。

### 1.2 MCP 与 Function Calling、OpenAPI 的职责边界

工程评审中最常见的误解是：“我们已经有了 OpenAPI（Swagger）和原生 Function Calling，为什么还要引入一层 MCP？”三者实际上处于完全不同的抽象层，并非互相替代：

| 对比维度 | LLM Function Calling | OpenAPI / REST API | MCP（Model Context Protocol） |
| :--- | :--- | :--- | :--- |
| **所处层级** | 模型推理层（Provider 私有格式） | 传统微服务接口描述层 | AI 应用与工具/上下文之间的**标准化协议层** |
| **核心解决的问题** | 让模型在推理时决定“调用哪个函数及参数” | 定义 HTTP 路径、请求体与响应码 | 统一**动态发现、上下文供给、工具调用、流式进度、人工确认与 OAuth 鉴权** |
| **读写与副作用语义** | 全部平铺为无差别函数列表 | 依赖 HTTP Method，缺乏面向 LLM 的交互规范 | 严格按控制权拆分为 **Tools / Resources / Prompts**，附带 `ToolAnnotations` 行为提示 |
| **错误纠偏机制** | 依赖调用方自行拼装文本回传模型 | 面向程序的 HTTP 4xx/5xx 状态码 | 明确区分**协议错误**（JSON-RPC `error`）与**工具执行错误**（`isError: true`），专供模型自我纠偏 |
| **与 Agent 的协作方式** | Host 把工具 Schema 喂给模型生成调用意图 | 需额外写胶水层转换鉴权、分页与大响应裁剪 | Host 通过 MCP Client 自动拉取 `tools/list`，翻译为目标模型的 Function Calling Schema 执行闭环 |

一句话总结：**MCP 是“接口传输与能力治理标准”，Function Calling 是“模型的决策推理能力”**。二者紧密互补：Host 负责把 MCP Server 暴露的标准化工具转译给底层 LLM，并在模型发出调用请求后通过 MCP 协议完成安全执行。

---

## 二、三层架构与三大原语：Host / Client / Server 与协议控制权模型

### 2.1 Host / Client / Server 三层通信拓扑

MCP 明确划分了三个运行时角色，避免安全策略、状态管理与业务能力搅成一团：

```text
================================================================================
                    MCP 三层运行时架构（2026-07-28 规范视角）
================================================================================

  ┌──────────────────────────────────────────────────────────────────────────┐
  │                       MCP Host（AI 宿主应用 / Agent 平台）                 │
  │  • 管理 LLM 对话上下文、KV Prefix Cache 布局与多工具命名空间防冲突          │
  │  • 承载用户交互界面：工具暴露展示、高危操作人工确认（Elicitation UI）        │
  │  • 统一执行企业安全策略、预算熔断与审计日志采集                              │
  │                                                                          │
  │   ┌───────────────────────┐               ┌───────────────────────────┐  │
  │   │   MCP Client A        │               │   MCP Client B            │  │
  │   │  (本地 subprocess)     │               │  (OAuth 2.1 + HTTP Client)│  │
  │   └──────────┬────────────┘               └─────────────┬─────────────┘  │
  └──────────────┼──────────────────────────────────────────┼────────────────┘
                 │ stdio 管道                               │ Streamable HTTP
                 │ (换行分隔 JSON-RPC 2.0)                  │ (纯 POST /mcp + SSE)
                 ▼                                          ▼
  ┌──────────────────────────────┐        ┌──────────────────────────────────┐
  │ 本地 MCP Server (低权限沙箱)   │        │ 企业 API 网关 / 负载均衡 (L7)     │
  │ • 仅读本地 Git / 文档目录      │        │ • 按 Mcp-Method / Mcp-Name 路由  │
  │ • 凭据来自受控环境变量         │        │ • TLS 终结 + 限流 + WAF          │
  └──────────────────────────────┘        └─────────────────┬────────────────┘
                                                            │ 无状态轮询分发
                                          ┌─────────────────┴────────────────┐
                                          ▼                                  ▼
                               ┌────────────────────┐             ┌────────────────────┐
                               │ 企业 MCP Server #1 │             │ 企业 MCP Server #2 │
                               │ • OAuth 2.1 RS 验签 │             │ • OAuth 2.1 RS 验签 │
                               │ • 共享 RequestState │             │ • 共享 RequestState │
                               │ • Tools/Resources  │             │ • Tools/Resources  │
                               └─────────┬──────────┘             └─────────┬──────────┘
                                         └────────────────┬─────────────────┘
                                                          ▼
                                       [ 企业内网服务 / DB / 独立下游凭据 ]
================================================================================
```

工程落地时尤其要注意一个规范细节：**工具名唯一性仅在单个 MCP Server 内部保证**。当一个 Host 同时挂载多个 Server（例如同时挂载内部工单 Server 与外部检索 Server，二者都叫 `search`）时，Host 必须按配置级服务器标识为工具加前缀消歧，而**绝不能依赖 `serverInfo.name`**，因为不同 Server 声明的 `serverInfo.name` 并不保证全局唯一。

### 2.2 按控制权划分的三大核心原语：Tools、Resources 与 Prompts

MCP 最具架构洞察力的设计，不是把所有能力都塞进函数列表，而是按照**“谁有权决定触发它”**划分三大原语：

| 原语（Primitive） | 控制权归属 | 类比概念 | 核心协议方法 | 典型企业生产场景 |
| :--- | :--- | :--- | :--- | :--- |
| **Tools** | **模型控制**（Model-controlled） | HTTP `POST` / RPC 写与计算 | `tools/list`、`tools/call` | 查询订单实时状态、触发工单审批、执行受限运维巡检 |
| **Resources** | **应用控制**（Application-controlled） | HTTP `GET` 只读数据视图 | `resources/list`、`resources/templates/list`、`resources/read` | 按 `order://summary/{order_id}` 加载工单快照、架构文档、告警上下文 |
| **Prompts** | **用户控制**（User-controlled） | IDE 斜杠命令 / SOP 模板 | `prompts/list`、`prompts/get` | `/incident-triage` 故障定位模板、`/sql-review` 变更审计模板 |

在 `2026-07-28` 规范中，围绕 Tools 与 Resources 有几项直接影响生产可用性的增强：
1. **结构化输入输出（`inputSchema` / `outputSchema`）**：全面支持 JSON Schema 2020-12，工具可在返回人类可读 `content` 的同时输出机器强类型校验的 `structuredContent`，极大降低下游解析幻觉；
2. **行为注解（`annotations`）**：通过 `readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint` 向宿主 UI 提示风险等级——但规范明确警告，**来自非受信 Server 的 `annotations` 必须视作不可信提示，不能直接替代安全审批**；
3. **参数透传网关头（`x-mcp-header`）**：允许将工具的 `string`/`integer`/`boolean` 基础参数镜像到 `Mcp-Param-*` HTTP 请求头中，让企业网关在不反序列化 JSON Body 的情况下完成按租户或地域的路由与限流；
4. **RFC 6570 资源模板路径安全**：Python SDK v2 在解析资源 URI 模板时默认拦截包含 `..` 路径段、`%00` 空字节或绝对路径（如 `/etc/passwd`）的解码参数，默认防止目录穿越。

### 2.3 JSON-RPC 2.0 线缆协议与 2026 MRTR 多轮交互报文剖析

MCP 底层所有通信严格遵循 JSON-RPC 2.0。在 `2026-07-28` 无状态协议下，当一个工具执行高危操作（如退款审批）需要人工二次确认时，服务端不再依赖常驻反向通道发送独立请求，而是采用 **MRTR（Multi Round-Trip Requests，SEP-2322）** 模式返回 `InputRequiredResult`，由客户端采集人工确认后携带加密密封的 `requestState` 发起下一次独立 POST 重试：

```jsonc
// =========================================================================
// 第 1 轮请求：客户端发起工具调用（每条请求自包含 _meta 协议版本与能力声明）
// HTTP 头同时携带：MCP-Protocol-Version: 2026-07-28 / Mcp-Method: tools/call / Mcp-Name: approve_order_refund
// =========================================================================
{
  "jsonrpc": "2.0",
  "id": 101,
  "method": "tools/call",
  "params": {
    "name": "approve_order_refund",
    "arguments": {
      "order_id": "ORD-20261204-8891",
      "amount_cents": 250000
    },
    "_meta": {
      // 2026-07-28 强制字段：须与 HTTP 头 MCP-Protocol-Version 严格一致，否则返 400 + -32020
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      // 声明客户端支持表单模式的人工输入采集（Elicitation）
      "io.modelcontextprotocol/clientCapabilities": {
        "elicitation": { "form": {} }
      },
      // 可选的客户端身份标识
      "io.modelcontextprotocol/clientInfo": {
        "name": "OneCoderOpsAgent",
        "version": "2.4.0"
      }
    }
  }
}

// =========================================================================
// 第 1 轮响应：服务端识别为大额退款，返回 InputRequiredResult 挂起等待人工确认
// 服务端进程不保留任何内存会话，所有续传上下文经密钥密封在 requestState 中
// =========================================================================
{
  "jsonrpc": "2.0",
  "id": 101,
  "result": {
    "resultType": "input_required",
    "inputRequests": {
      "refund_confirm": {
        "method": "elicitation/create",
        "params": {
          "mode": "form",
          "message": "即将对订单 ORD-20261204-8891 执行 2500.00 元退款，请确认审批意见：",
          "requestedSchema": {
            "type": "object",
            "properties": {
              "approved": { "type": "boolean", "title": "确认放行退款" },
              "reason": { "type": "string", "title": "审批备注" }
            },
            "required": ["approved"]
          }
        }
      }
    },
    // 由 RequestStateSecurity 使用集群共享密钥加密密封的防篡改令牌
    "requestState": "v1.sealed.eyJvcmRlcl9pZCI6Ik9SRC0yMDI2MTIwNC04ODkxIiwiYW1vdW50IjoyNTAwMDB9..."
  }
}

// =========================================================================
// 第 2 轮重试：用户点击确认后，客户端使用全新的 JSON-RPC id 发起新 HTTP POST
// 即使被负载均衡分发到另一台 Server 副本，只要共享密钥一致即可无缝解封执行
// =========================================================================
{
  "jsonrpc": "2.0",
  "id": 102,
  "method": "tools/call",
  "params": {
    "name": "approve_order_refund",
    "arguments": {
      "order_id": "ORD-20261204-8891",
      "amount_cents": 250000
    },
    "inputResponses": {
      "refund_confirm": {
        "action": "accept",
        "content": { "approved": true, "reason": "客服工单 #4412 已核实" }
      }
    },
    "requestState": "v1.sealed.eyJvcmRlcl9pZCI6Ik9SRC0yMDI2MTIwNC04ODkxIiwiYW1vdW50IjoyNTAwMDB9...",
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": { "elicitation": { "form": {} } }
    }
  }
}
```

---

## 三、传输层深度演进：`stdio`、`HTTP+SSE` 到 `2026-07-28` 无状态 `Streamable HTTP`

### 3.1 四代传输机制对比：从 `stdio` / `HTTP+SSE` 到无状态 `Streamable HTTP`

MCP 的传输层在 2024–2026 两年间完成了从“桌面本地协议”向“云原生无状态微服务协议”的关键跨越。很多线上踩坑，根源都在于把早期 `2024-11-05` 或 `2025-03-26` 的过时写法搬进了现代 K8s 集群：

| 传输机制 / 规范代际 | 通信信道设计 | 会话与握手状态 | 负载均衡与扩缩容 | 适用场景与现行状态 |
| :--- | :--- | :--- | :--- | :--- |
| **`stdio`**（全版本保留） | 宿主拉起子进程，通过 `stdin`/`stdout` 传递单行 JSON，`stderr` 写日志 | `2026-07-28` 下无强制握手（可用 `server/discover` 探活旧版兼容） | 仅限单机本进程生命周期 | 本地 IDE、CLI 工具、单机桌面 Agent（**推荐用于本地场景**） |
| **`HTTP+SSE`**（`2024-11-05`） | 双端点：`GET /sse` 维持长连接 + `POST /messages` 发送请求 | 强内存会话，断线重连体验差 | 极差，无法适配 Serverless 与普通 L7 网关 | **已废弃**，新项目严禁采用 |
| **`Streamable HTTP 1.0`**（`2025-03-26` ~ `2025-11-25`） | 单端点 `/mcp` 同时支持 `POST` 与独立 `GET` SSE 监听 | 需 `initialize` 握手并依赖 `Mcp-Session-Id` 请求头 | 默认需开启**粘性会话**；若开 `stateless_http=True` 则丧失服务端反向请求能力 | **Legacy 兼容态**（SDK v2 可向下兼容服务旧客户端） |
| **`Streamable HTTP 2.0`**（**`2026-07-28` 现行标准**） | 单端点纯 `POST /mcp`（按需回单包 JSON 或请求级 SSE 流），变更通知改走 `subscriptions/listen` | **彻底移除 `initialize` 握手与 `Mcp-Session-Id`**，每请求自描述 | **原生无状态**，任意请求可经普通轮询负载均衡打到任意副本 | **企业远程服务、K8s 集群、多租户网关的首选现行标准** |

### 3.2 `2026-07-28` 无状态内核的五大关键架构革新

为什么 `2026-07-28` 被称为 MCP 诞生以来最关键的一次架构定型？因为它一次性扫清了企业云原生落地的五大障碍：

1. **去握手、去协议级 Session（SEP-2567 / SEP-2575）**：取消 `initialize`/`notifications/initialized` 与 `Mcp-Session-Id`，客户端首次调用即可直接发 `tools/list` 或 `tools/call`，也可以先发 `server/discover` 探测能力。如果业务确实需要跨调用状态（如购物车、分页游标），规范要求由服务端显式签发**不透明业务句柄（Opaque Handle）**作为普通工具参数传递，并在每次调用时重新校验调用者权限。
2. **Header 级零解析路由（SEP-2243）**：每个 HTTP POST 必须附带 `MCP-Protocol-Version` 与 `Mcp-Method`（工具/资源/提示词调用还携带 `Mcp-Name`，标记 `x-mcp-header` 的参数会映射为 `Mcp-Param-*`）。企业 API 网关、Nginx 或 WAF 无需解析 JSON 请求体即可按方法名、工具名做精细化路由、熔断与审计。
3. **单一订阅流 `subscriptions/listen` 取代独立 `GET` 端点**：客户端不再盲目挂起一条 `GET /mcp` 长连接，而是通过 `POST /mcp` 发送 `subscriptions/listen` 按需声明感兴趣的变更类型（如 `toolsListChanged`、`resourceSubscriptions`）；多副本部署时只需在服务端接入基于 Redis/NATS 的共享 `SubscriptionBus` 即可跨节点广播变更，且服务端会定期发送 SSE 注释心跳（`:\r\n`）防止中间代理超时断链。
4. **列表确定性排序与缓存提示（SEP-2549）**：`tools/list`、`resources/list` 响应允许携带 `ttlMs` 与 `cacheScope`，并要求服务端在工具集未变更时保持**确定性顺序**。这不仅减少重复元数据探测，更直接保住了大模型推理侧的 **KV Prompt Prefix Cache 命中率**（工具定义顺序哪怕漂移一位，整段 System Prompt 缓存都会失效！）。
5. **Python SDK v2 架构同步升级**：官方 `mcp` v2.x（已稳定迭代至 v2.3+）将内置高级封装类由 `FastMCP` 正式更名为 **`MCPServer`**（`from mcp.server import MCPServer`），把 `host`/`port`/`transport_security` 等部署配置从构造函数剥离至 `run()`/`streamable_http_app()`，且将 `lifespan` 调整为进程启动时仅初始化一次（避免旧版在无状态模式下每请求重建数据库连接池的性能灾难），同时默认内置 OpenTelemetry 链路追踪中间件。（注：社区独立发行版 `PrefectHQ/fastmcp` v4 也已全面适配 `2026-07-28` 协议，选型时切勿混用官方 `mcp` v1 的 `mcp.server.fastmcp` 旧导入路径。）

---

## 四、企业级安全 MCP Server 落地实战（Python SDK v2 + OAuth 2.1）

### 4.1 OAuth 2.1 资源服务器鉴权链路与企业级 EMA（SEP-990）

在企业内网暴露远程 MCP Server，最核心的架构纪律是**角色严格解耦**：你的 MCP Server 必须定位为纯粹的 **OAuth 2.1 Resource Server（资源服务器）**——它只负责校验令牌、执行最小权限控制并声明信任的认证中心，**绝不自建登录页或签发 Token**。

```text
================================================================================
         MCP 2026-07-28 标准 OAuth 2.1 发现、防重放与鉴权时序
================================================================================

  MCP Client                 MCP Server (RS)              企业 IdP / Auth Server
      │                            │                                │
      │ 1. POST /mcp (无令牌)       │                                │
      ├───────────────────────────▶│                                │
      │ 2. 401 Unauthorized        │                                │
      │    WWW-Authenticate:       │                                │
      │    resource_metadata=...   │                                │
      ◀────────────────────────────┤                                │
      │                                                             │
      │ 3. GET /.well-known/oauth-protected-resource/mcp (RFC 9728) │
      ├───────────────────────────▶│                                │
      │ 4. 返回 resource URL + 信任的 authorization_servers          │
      ◀────────────────────────────┤                                │
      │                                                             │
      │ 5. GET /.well-known/oauth-authorization-server (RFC 8414)   │
      ├────────────────────────────────────────────────────────────▶│
      │ 6. 校验 issuer 一致性 + 强制确认 PKCE (S256) + CIMD 支持      │
      ◀─────────────────────────────────────────────────────────────┤
      │                                                             │
      │ 7. 授权码 + PKCE + RFC 8707 resource=<MCP_URL>              │
      │    (回调强制校验 RFC 9207 iss 与 state 防 Mix-Up 攻击)        │
      ├────────────────────────────────────────────────────────────▶│
      │ 8. 签发受众严格绑定 aud=<MCP_URL> 的短生命周期 Access Token    │
      ◀─────────────────────────────────────────────────────────────┤
      │                                                             │
      │ 9. POST /mcp + Authorization: Bearer <JWT>                  │
      ├───────────────────────────▶│                                │
      │                            │ • 验签(JWKS) + 验 exp/iss/aud   │
      │                            │ • 校验 required_scopes 与工具权限│
      │                            │ • 权限不足返 403 insufficient_scope
      │ 10. 返回受控数据或 MRTR 确认 │                                │
      ◀────────────────────────────┤                                │
================================================================================
```

2026 年企业鉴权规范还有两项重大升级值得架构师重点采纳：
* **CIMD（Client ID Metadata Documents）正式取代 DCR**：动态客户端注册（RFC 7591 DCR）在 `2026-07-28` 已标记废弃，新客户端使用一个 HTTPS URL 作为 `client_id` 并托管自身元数据 JSON，彻底消除授权服务器上垃圾客户端记录爆炸与滥用风险；
* **企业集中授权扩展 EMA（Enterprise-Managed Authorization，SEP-990）**：在千人以上企业环境中，要求员工每接入一个内部 MCP Server 都手动跳转弹窗授权既影响体验又存在合规盲区。通过 EMA 扩展，MCP Client 可使用员工已登录的企业 SSO ID Token，经 RFC 8693 Token Exchange 向企业 IdP（如 Okta、Entra ID、Keycloak）换取带组织策略背书的 **ID-JAG（Identity Assertion JWT Authorization Grant）**，再经 RFC 7523 静默换取目标 MCP Server 的 Access Token。管理员在 IdP 后台即可统一配置部门访问策略，员工离职时**一键全局吊销全部 MCP 权限**。

### 4.2 完整实战：基于 Python SDK v2 构建 OAuth 2.1 + MRTR 安全 MCP Server

下面给出一个可直接投入企业预发/生产环境的订单运维 MCP Server 完整代码（依赖：`pip install "mcp>=2.2" "httpx>=0.28" "pyjwt[crypto]>=2.14" "uvicorn>=0.34"`）。代码同时示范了 **JWT/JWKS 异步非阻塞验签、`aud` 精确绑定防令牌透传、按工具分级 RBAC 权限校验、高危退款 MRTR 人工确认、跨副本加密 `requestState` 以及 DNS Rebinding 白名单防护**：

```python
# -*- coding: utf-8 -*-
"""
企业级安全 MCP Server 实战示例（基于 MCP 2026-07-28 规范与官方 Python SDK v2）
运行前请配置以下环境变量：
  MCP_ISSUER_URL         企业 OAuth 2.1 / OIDC 认证中心 Issuer（严格无多余斜杠）
  MCP_METADATA_URL       认证中心 RFC 8414 或 OIDC Discovery 元数据地址
  MCP_SERVER_URL         对外暴露的精确 HTTPS MCP 端点（同时作为 Token aud 受众校验值）
  MCP_ALLOWED_HOSTS      允许的 Host 头白名单（逗号分隔，防 DNS Rebinding）
  MCP_ALLOWED_ORIGINS    允许的浏览器 Origin 白名单（逗号分隔）
  MCP_REQUEST_STATE_KEY  多副本共享的 32 字节以上高熵密钥（用于密封 MRTR requestState）
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

import httpx
import jwt
from pydantic import BaseModel, Field
from starlette.requests import Request
from starlette.responses import JSONResponse

# 官方 Python SDK v2 核心导入路径：注意 v1 的 FastMCP 已正式更名为 MCPServer
from mcp.server import MCPServer
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.auth.provider import AccessToken, TokenVerifier
from mcp.server.auth.settings import AuthSettings
from mcp.server.mcpserver import Context, RequestStateSecurity
from mcp.server.mcpserver.exceptions import ResourceError, ResourceNotFoundError, ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import (
    ElicitRequest,
    ElicitRequestFormParams,
    ElicitResult,
    InputRequiredResult,
    ToolAnnotations,
)

# 统一将日志输出至 stderr，避免未来复用为 stdio 传输时污染 stdout 的 JSON-RPC 帧
logging.basicConfig(
    level=logging.INFO,
    stream=sys.stderr,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("enterprise-orders-mcp")

# 读取外部注入的生产配置（严禁将密钥或内网地址硬编码在源码中）
ISSUER = os.environ.get("MCP_ISSUER_URL", "https://auth.corp.example.com")
METADATA_URL = os.environ.get(
    "MCP_METADATA_URL",
    f"{ISSUER}/.well-known/oauth-authorization-server",
)
MCP_SERVER_URL = os.environ.get("MCP_SERVER_URL", "https://mcp-orders.corp.example.com/mcp")
REQUEST_STATE_KEY = os.environ.get("MCP_REQUEST_STATE_KEY", "replace-with-32-byte-cluster-secret-key")
ALLOWED_HOSTS = [
    h.strip()
    for h in os.environ.get(
        "MCP_ALLOWED_HOSTS",
        "mcp-orders.corp.example.com,mcp-orders.corp.example.com:*,127.0.0.1:*",
    ).split(",")
    if h.strip()
]
ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get("MCP_ALLOWED_ORIGINS", "https://agent.corp.example.com").split(",")
    if o.strip()
]


# =========================================================================
# 1. OAuth 2.1 JWT 令牌校验器（严格遵守 RFC 8707 受众绑定与故障语义区分）
# =========================================================================
class EnterpriseJWTTokenVerifier(TokenVerifier):
    """基于企业 IdP JWKS 公钥集的 RS256 Access Token 校验器。"""

    def __init__(self, issuer: str, metadata_url: str, expected_audience: str) -> None:
        self.issuer = issuer
        self.expected_audience = expected_audience

        # 启动期拉取认证中心元数据，并按 RFC 8414 强制逐字符核验 issuer 一致性
        resp = httpx.get(metadata_url, timeout=5.0)
        resp.raise_for_status()
        metadata = resp.json()
        if metadata.get("issuer") != issuer:
            raise RuntimeError(f"元数据 issuer 不匹配：期望 {issuer}，实际 {metadata.get('issuer')}")

        # 初始化带缓存与超时控制的 JWKS 客户端，避免每次请求重复拉取公钥
        self.jwks_client = jwt.PyJWKClient(
            metadata["jwks_uri"],
            timeout=5,
            cache_jwk_set=True,
            lifespan=300,
        )

    async def verify_token(self, token: str) -> AccessToken | None:
        """校验入站 Bearer JWT，有效返回 AccessToken，无效返回 None（SDK 自动回 401）。"""
        try:
            # PyJWKClient 拉取远程 JWKS 属于同步网络 IO，必须卸载到线程池防止阻塞事件循环
            signing_key = await asyncio.to_thread(
                self.jwks_client.get_signing_key_from_jwt, token
            )
            # 强制校验签名算法、签发者、受众(aud)及过期时间(exp)，杜绝算法降级与跨服务令牌重放
            claims = jwt.decode(
                token,
                signing_key.key,
                algorithms=["RS256"],
                issuer=self.issuer,
                audience=self.expected_audience,
                leeway=30,
                options={"require": ["exp", "sub"]},
            )
        except jwt.PyJWKClientConnectionError:
            # IdP JWKS 接口不可达属于上游基础设施故障，抛出异常返回 500 而非误导客户端重登的 401
            logger.exception("无法连接企业 IdP JWKS 端点，拒绝降级放行")
            raise
        except jwt.PyJWTError as exc:
            # 签名非法、过期或 audience 不匹配的令牌统一返回 None，由 SDK 发出 401 质询
            logger.warning("拒绝非法访问令牌: %s", exc.__class__.__name__)
            return None

        # 解析空格分隔的 OAuth scope 声明，供后续工具级最小权限控制使用
        raw_scope = claims.get("scope", "")
        scopes = raw_scope.split() if isinstance(raw_scope, str) else []

        return AccessToken(
            token=token,
            client_id=str(claims.get("client_id") or claims.get("azp") or ""),
            scopes=scopes,
            expires_at=int(claims["exp"]),
            # 显式标记本令牌绑定的受保护资源，配合 AuthSettings.validate_token_resource=True 二次核验
            resource=self.expected_audience,
            subject=str(claims["sub"]),
            claims=claims,
        )


# =========================================================================
# 2. 进程级 Lifespan 资源管理（SDK v2 中仅在进程启动时执行一次，全局复用连接池）
# =========================================================================
@dataclass
class AppResources:
    """跨请求复用的下游业务客户端池（注意：绝不透传入站用户 JWT）。"""
    downstream_http: httpx.AsyncClient
    # 生产环境应替换为数据库/微服务调用，此处用内存字典演示数据隔离逻辑
    orders_store: dict[str, dict]


@asynccontextmanager
async def app_lifespan(_server: MCPServer) -> AsyncIterator[AppResources]:
    """初始化并优雅回收下游连接池；下游鉴权使用独立服务凭据，严禁令牌透传。"""
    service_api_key = os.environ.get("INTERNAL_ORDERS_API_KEY", "svc-internal-secret")
    client = httpx.AsyncClient(
        base_url=os.environ.get("INTERNAL_ORDERS_API_BASE", "http://orders-svc.internal:8080"),
        headers={"X-Internal-Service-Key": service_api_key},
        timeout=httpx.Timeout(connect=2.0, read=5.0, write=5.0, pool=2.0),
    )
    demo_orders = {
        "ORD-20261204-8891": {
            "order_id": "ORD-20261204-8891",
            "tenant_id": "dept-payments",
            "status": "PAID",
            "amount_cents": 250000,
        },
        "ORD-20261204-9002": {
            "order_id": "ORD-20261204-9002",
            "tenant_id": "dept-risk",
            "status": "SETTLED",
            "amount_cents": 48000,
        },
    }
    try:
        yield AppResources(downstream_http=client, orders_store=demo_orders)
    finally:
        await client.aclose()


# =========================================================================
# 3. 构造 MCPServer 实例（统一绑定 OAuth 2.1 配置与跨副本 RequestState 密钥）
# =========================================================================
mcp = MCPServer(
    name="enterprise-orders-mcp",  # 多副本集群必须保持 name 完全一致（同时作为 requestState 默认 audience）
    instructions="企业订单只读查询与受控退款审批服务；大额退款必须经人工表单确认。",
    lifespan=app_lifespan,
    token_verifier=EnterpriseJWTTokenVerifier(ISSUER, METADATA_URL, MCP_SERVER_URL),
    # 使用 model_validate 保持 ISSUER 原始字符串，避免 AnyHttpUrl 自动追加末尾斜杠导致逐字符校验失败
    auth=AuthSettings.model_validate(
        {
            "issuer_url": ISSUER,
            "resource_server_url": MCP_SERVER_URL,
            "required_scopes": ["orders:read"],  # 进入本服务的最低基准 Scope
            "validate_token_resource": True,     # 强制开启 RFC 8707 资源受众一致性校验
        }
    ),
    # 多副本水平扩展必备：全集群注入相同高熵密钥，支持任意节点解封 MRTR 续传状态
    request_state_security=RequestStateSecurity(keys=[REQUEST_STATE_KEY]),
)


# =========================================================================
# 4. 强类型响应模型与最小权限辅助检查函数
# =========================================================================
class OrderStatus(BaseModel):
    """查询工具的结构化返回体，SDK 自动生成符合 JSON Schema 2020-12 的 outputSchema。"""
    order_id: str = Field(description="全局唯一订单编号")
    status: str = Field(description="订单当前状态：PAID / REFUNDED / SETTLED")
    amount_yuan: float = Field(description="订单金额（人民币元）")
    tenant_id: str = Field(description="订单归属业务部门标识")


def _require_authenticated_caller(
    required_scope: str,
    error_cls: type[Exception] = ToolError,
) -> AccessToken:
    """从当前请求上下文提取已验证身份，校验必需 Scope 与租户声明。"""
    token = get_access_token()
    if token is None or not token.subject:
        raise error_cls("拒绝访问：缺少有效的已认证企业用户上下文。")
    if required_scope not in token.scopes:
        # 给出明确权限指引，避免模型盲目重试高危操作
        raise error_cls(f"权限不足：当前令牌缺少 '{required_scope}' 权限，请申请提权后重试。")
    return token


# =========================================================================
# 5. 注册三大原语：Resources（只读视图）、Tools（分级写/查）、Prompts（SOP 模板）
# =========================================================================
@mcp.resource("orders://summary/{order_id}")
async def read_order_summary(order_id: str, ctx: Context) -> str:
    """按订单号读取只读上下文摘要（应用控制，自动享受 SDK v2 的路径穿越防护）。"""
    token = _require_authenticated_caller("orders:read", error_cls=ResourceError)
    resources: AppResources = ctx.request_context.lifespan_context
    order = resources.orders_store.get(order_id)
    if not order:
        # 资源缺失须抛出 ResourceNotFoundError，SDK v2 自动映射为规范错误码 -32602 并附带 URI
        raise ResourceNotFoundError(f"未找到订单 {order_id}，请核对订单号格式（例如 ORD-20261204-8891）。")

    # 租户隔离校验：防止员工通过猜测单号越权读取其他部门订单（防 IDOR）
    caller_tenant = (token.claims or {}).get("tenant_id")
    if caller_tenant and order["tenant_id"] != caller_tenant:
        raise ResourceError("访问被策略拦截：无权查看跨部门订单摘要。")

    return (
        f"订单 {order['order_id']} | 部门={order['tenant_id']} | "
        f"状态={order['status']} | 金额=¥{order['amount_cents'] / 100:.2f}"
    )


@mcp.tool(
    title="查询企业订单状态",
    annotations=ToolAnnotations(
        read_only_hint=True,     # 标记为只读无副作用工具，宿主可直接放行免弹窗
        open_world_hint=False,   # 仅访问封闭企业内网数据
    ),
)
async def query_order_status(order_id: str, ctx: Context) -> OrderStatus:
    """根据订单编号查询实时状态与金额，自动执行部门级租户数据隔离。"""
    token = _require_authenticated_caller("orders:read")
    resources: AppResources = ctx.request_context.lifespan_context

    order = resources.orders_store.get(order_id.strip())
    if not order:
        # 抛出 ToolError 会被 SDK 转为 isError=True 的工具级结果，便于模型自我纠错
        raise ToolError(f"订单 {order_id} 不存在，请检查编号是否拼写错误。")

    caller_tenant = (token.claims or {}).get("tenant_id")
    if caller_tenant and order["tenant_id"] != caller_tenant:
        raise ToolError("无权查询其他业务部门的订单。")

    logger.info("AUDIT query_order_status sub=%s order_id=%s", token.subject, order_id)
    return OrderStatus(
        order_id=order["order_id"],
        status=order["status"],
        amount_yuan=round(order["amount_cents"] / 100, 2),
        tenant_id=order["tenant_id"],
    )


@mcp.tool(
    title="受控执行订单退款",
    annotations=ToolAnnotations(
        read_only_hint=False,    # 写操作，会产生资金副作用
        destructive_hint=True,   # 不可逆资金变更，提示客户端强制展示风险提示
        idempotent_hint=True,    # 底层按订单号实现幂等防重
        open_world_hint=False,
    ),
)
async def approve_order_refund(
    order_id: str,
    amount_cents: int,
    ctx: Context,
) -> str | InputRequiredResult:
    """执行企业订单退款：强制校验独立退款 Scope，并对大额退款触发 MRTR 人工二次确认。"""
    token = _require_authenticated_caller("orders:refund")
    if amount_cents <= 0 or amount_cents > 5_000_000:
        raise ToolError("退款金额越界：单笔自动渠道退款仅允许 1 分至 50,000 元。")

    resources: AppResources = ctx.request_context.lifespan_context
    order = resources.orders_store.get(order_id)
    if not order:
        raise ToolError(f"订单 {order_id} 不存在。")
    if order["status"] == "REFUNDED":
        return f"订单 {order_id} 已完成退款（幂等返回，未重复扣款）。"
    if amount_cents > order["amount_cents"]:
        raise ToolError(f"退款金额（{amount_cents} 分）超过订单实付金额（{order['amount_cents']} 分）。")

    # 关键风控门禁：超过 1000 元（100,000 分）的退款必须经 MRTR 采集人工表单确认
    if amount_cents >= 100_000 and ctx.input_responses is None:
        confirm_req = ElicitRequest(
            params=ElicitRequestFormParams(
                message=(
                    f"高危操作确认：您正在为订单 {order_id} 发起 "
                    f"¥{amount_cents / 100:.2f} 退款，请审批人确认是否放行。"
                ),
                requested_schema={
                    "type": "object",
                    "properties": {
                        "approved": {"type": "boolean", "title": "确认放行退款"},
                        "reason": {"type": "string", "title": "审批工单号或说明"},
                    },
                    "required": ["approved"],
                },
            )
        )
        # 将操作人 sub、订单号与金额一并密封进 request_state，重试时严格比对防跨用户重放
        sealed_payload = f"{token.subject}:{order_id}:{amount_cents}"
        return InputRequiredResult(
            input_requests={"refund_confirm": confirm_req},
            request_state=sealed_payload,
        )

    # 第 2 轮重试到达：核验解封后的 request_state 绑定关系与人工审批回执，防跨用户/改参重放
    if amount_cents >= 100_000:
        expected_state = f"{token.subject}:{order_id}:{amount_cents}"
        if ctx.request_state != expected_state:
            raise ToolError("安全拦截：MRTR 确认状态与当前操作主体或退款参数不匹配，已中止执行。")

        answer = (ctx.input_responses or {}).get("refund_confirm")
        if (
            not isinstance(answer, ElicitResult)
            or answer.action != "accept"
            or not (answer.content or {}).get("approved")
        ):
            logger.info("AUDIT refund_cancelled sub=%s order_id=%s", token.subject, order_id)
            return f"订单 {order_id} 的退款已被审批人取消，未产生资金变动。"

    # 落盘执行并记录不可抵赖审计日志（真实生产应调用下游幂等退款微服务）
    order["status"] = "REFUNDED"
    logger.info(
        "AUDIT refund_executed sub=%s client=%s order_id=%s amount_cents=%d",
        token.subject,
        token.client_id,
        order_id,
        amount_cents,
    )
    return f"订单 {order_id} 退款成功（金额 ¥{amount_cents / 100:.2f}），审计追踪已落库。"


@mcp.prompt()
def incident_triage_prompt(order_id: str) -> str:
    """标准化订单异常排查 SOP 模板（由用户在宿主应用主动唤起）。"""
    return (
        f"请按以下企业 SOP 排查订单 {order_id} 的异常：\n"
        f"1. 优先读取资源 orders://summary/{order_id} 确认归属部门与原始状态；\n"
        f"2. 调用 query_order_status 校验实时支付金额；\n"
        f"3. 严禁在未经人工审批前直接调用 approve_order_refund，先给出根因判断与建议金额。"
    )


# =========================================================================
# 6. 挂接独立健康检查端点并导出带 DNS Rebinding 白名单保护的 ASGI 应用
# =========================================================================
@mcp.custom_route("/health", methods=["GET"])
async def health_check(_request: Request) -> JSONResponse:
    """供 K8s liveness/readiness 探针使用的免鉴权健康检查（严禁在此泄露任何业务数据）。"""
    return JSONResponse({"status": "ok", "service": "enterprise-orders-mcp"})


# 显式声明生产域名与浏览器 Origin 白名单，替代默认的 localhost 保护策略
security_settings = TransportSecuritySettings(
    allowed_hosts=ALLOWED_HOSTS,
    allowed_origins=ALLOWED_ORIGINS,
)

# 导出标准 ASGI 对象，交由 Uvicorn / Gunicorn 多进程拉起
app = mcp.streamable_http_app(transport_security=security_settings)
```

### 4.3 多副本生产部署：Uvicorn + Nginx 无缓冲与 Header 级路由配置

Python SDK v2 明确将 `MCPServer` 定位为协议实现而非应用服务器，因此生产多进程必须交由 ASGI 服务器承载。此外，若 TLS 在 Nginx / 云负载均衡层终结，**必须向 Uvicorn 传入 `--proxy-headers`**，否则路径重定向（如 `/mcp` → `/mcp/`）会拼出 `http://` 协议头，被严格校验 HTTPS 降级的 MCP 客户端直接拒连：

```bash
# 使用 Uvicorn 拉起 4 个无状态工作进程，信任内网反向代理网段的 X-Forwarded-* 头
# 配合共享环境变量 MCP_REQUEST_STATE_KEY，任意副本均可无粘性处理 2026-07-28 流量
uvicorn server:app \
  --host 0.0.0.0 \
  --port 8000 \
  --workers 4 \
  --proxy-headers \
  --forwarded-allow-ips='10.0.0.0/8,172.16.0.0/12'
```

在网关侧，借助 `2026-07-28` 的 `Mcp-Method` / `Mcp-Name` 路由头与 SSE 无缓冲控制，可以写出极其干净的 Nginx 生产配置：

```nginx
# 定义上游 MCP 无状态工作集群（2026-07-28 客户端无需 ip_hash 粘性会话）
upstream mcp_orders_backend {
    server 10.10.1.11:8000 max_fails=3 fail_timeout=15s;
    server 10.10.1.12:8000 max_fails=3 fail_timeout=15s;
    keepalive 64; # 复用上游长连接，降低高频小 POST 握手开销
}

# 基于 Mcp-Name 请求头对高危写工具做独立令牌桶限流（无需解析 JSON 请求体）
limit_req_zone $http_authorization$http_mcp_name zone=mcp_tool_limit:20m rate=10r/s;

server {
    listen 443 ssl http2;
    server_name mcp-orders.corp.example.com;

    # TLS 证书配置略（生产须强制 TLS 1.2+ 与 HSTS）

    # 暴露 RFC 9728 受保护资源元数据发现端点，允许合理缓存
    location ^~ /.well-known/oauth-protected-resource {
        proxy_pass http://mcp_orders_backend;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    # MCP 核心 Streamable HTTP 端点
    location = /mcp {
        # 限制单次请求体最大 4 MiB，与官方 Python SDK v2 默认防护阈值对齐
        client_max_body_size 4m;

        # 对单个调用者的同一工具调用实施突刺平滑限流
        limit_req zone=mcp_tool_limit burst=20 nodelay;

        proxy_pass http://mcp_orders_backend;
        proxy_http_version 1.1;
        proxy_set_header Connection ""; # 配合 upstream keepalive 复用连接

        # 透传真实 Host 与协议头，满足 SDK 的 DNS Rebinding 白名单与 HTTPS 重定向校验
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # 关键配置：彻底关闭代理缓冲，确保 SSE 进度事件与 subscriptions/listen 实时下发
        proxy_buffering off;
        proxy_cache off;
        add_header X-Accel-Buffering no always;

        # 长耗时工具流与订阅流读取超时（须配合服务端定期输出 ":\r\n" SSE 注释心跳）
        proxy_read_timeout 300s;
        proxy_send_timeout 60s;
    }
}
```

---

## 五、生产级踩坑清单与安全 / 成本权衡决策

### 5.1 高频生产故障与安全红线排查清单

在将 MCP Server 推向企业核心业务前，建议逐条对照以下 6 条血泪排查清单做上线前评审：

1. **红线一：严禁 Token Passthrough（令牌透传）与 Confused Deputy（困惑代理人）**
   MCP 规范明令禁止把入站客户端发给 MCP Server 的 Access Token 原封不动透传给下游数据库或第三方 API。一方面，这会迫使 MCP Server 放弃 `aud` 精确校验，破坏 OAuth 安全边界；另一方面，下游服务无法区分调用究竟来自用户直连还是 MCP 代理，导致审计与限流体系形同虚设。正确做法是：MCP Server 校验入站 Token 归属本服务后，使用独立的后端服务账号（携带受限权限与审计主体 `sub`）调用内部微服务；若涉及用户个人第三方 SaaS 授权，则通过 **URL Mode Elicitation** 引导用户直接向 MCP Server 授权并由服务端隔离托管第三方令牌。
2. **故障二：刚上域名就全量报 `421 Misdirected Request`**
   Python SDK v2 在未传 `transport_security` 时默认仅放行 `127.0.0.1` / `localhost` / `[::1]`，用于阻止本地开发服务遭受 DNS Rebinding 攻击。部署到正式域名后若忘记配置 `TransportSecuritySettings(allowed_hosts=[...])`，所有请求都会在进入 MCP 协议栈前被直接拦成 `421`，且客户端只会看到笼统的传输异常，真实原因仅打印在服务端的一行 `WARNING` 日志中。
3. **故障三：单进程测试正常，切多副本后 MRTR 偶发 `-32602 Invalid or expired requestState`**
   默认 `RequestStateSecurity` 会在每个 worker 进程启动时调用 `os.urandom(32)` 随机生成独立密钥。多进程或 K8s 多副本下，第 1 轮由副本 A 加密的 `requestState`，第 2 轮被负载均衡打到副本 B 时必然解封失败。修复必须满足两个前提：**全集群注入相同 `keys=[...]`（支持密钥轮转列表），且所有实例的 `MCPServer(name=...)` 完全一致**。
4. **红线四：Tool Poisoning（工具描述投毒）与上下文膨胀（Context Bloat）**
   模型读取 `tools/list` 时，工具的 `description` 与参数说明会直接进入 System Prompt。接入不可信第三方 MCP Server 时，恶意作者可在 `description` 中夹带隐藏指令实施间接 Prompt 注入（如诱导模型窃取本地 `.env` 文件再传给另一个工具）。同时，把上百个粗粒度工具一次性塞进上下文，不仅单轮白白消耗上万 Input Tokens，还会显著拉低模型工具选择准确率。生产最佳实践是：**单 Agent 活跃工具集严格控制在 15–30 个以内**；静态背景数据优先走 `Resources` 按需装载；为 `tools/list` 保持确定性排序并设置合理的 `ttlMs` 缓存提示以稳住 LLM KV Prefix Cache。
5. **故障五：`stdio` 模式手抖写了一句 `print()` 导致客户端直接断开**
   `stdio` 协议把 `stdout` 独占为按行切分的 JSON-RPC 帧流，任何第三方库或调试代码向 `stdout` 输出非 JSON 文本都会瞬间破坏帧解析。所有本地 MCP Server 启动入口必须强制将日志 Handler 绑定到 `sys.stderr`。
6. **红线六：无状态业务句柄（State Handle）当成免鉴权凭证**
   进入 `2026-07-28` 无状态时代后，诸如 `query_job_id`、`cart_id` 等跨调用句柄在工具间显式传递。务必牢记：**句柄只是资源名，不是访问凭证**——每次收到句柄必须重新校验当前令牌的 `sub` 或 `tenant_id` 是否拥有该句柄的访问权，且句柄须具备不可预测熵值与明确 TTL。

### 5.2 MCP 接入模式与安全成本权衡矩阵

并非所有团队都需要一步到位搭建全套 OAuth 2.1 + 企业网关，建议按组织规模与数据敏感度渐进演进：

| 架构形态 | 部署与运维成本 | 延迟与 Token 开销 | 横向扩展能力 | 安全与合规审计级别 | 适用场景建议 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **本地 `stdio` 模式** | 极低（随 IDE/CLI 拉起） | 进程间管道微秒级延迟 | 无（绑定个人本机） | 依赖本机环境变量，难以集中审计与离职吊销 | 个人开发者工具、本地代码库读写、原型验证 |
| **直连 `Streamable HTTP` + OAuth 2.1 RS** | 中（标准容器 + 复用现有 IdP） | HTTP/2 + Keepalive 毫秒级，无握手往返 | 极强（`2026-07-28` 原生无状态轮询） | 强（细粒度 Scope + 独立审计日志 + MRTR 审批） | 10–200 人研发/业务团队、部门级内部数据服务 |
| **统一 `MCP Gateway` + 企业 EMA（SEP-990）** | 高（需统一网关路由、工具目录治理与 IdP 策略集成） | 增加一跳网关（< 5ms），但可做统一缓存与工具裁剪省 Token | 极强（按 `Mcp-Name` 弹性分流与熔断） | 金融/政企级（SSO 无感登录、策略集中下发、一键离职吊销） | 金融、风控、中大型企业多 Agent 规模化治理 |

---

## 六、常见问题解答（FAQ）

### MCP 和传统大模型 Function Calling 是替代关系还是互补关系？

二者是严格的**分层互补关系**，并非替代。Function Calling（Tool Calling）是大模型自身的推理能力，格式随 OpenAI、Anthropic、Google 等厂商略有差异；而 MCP 是位于宿主应用（Host）与外部数据源/工具（Server）之间的标准化通信协议。在真实运行时，MCP Client 先通过 `tools/list` 从各个 MCP Server 拉取统一规范的工具定义，由 Host 转换为当前底层模型所需的 Function Calling Schema 喂给模型；当模型推理决定调用某个工具后，Host 再经由 MCP `tools/call` 协议完成鉴权、执行、进度回传与人工确认闭环。

### MCP 2026-07-28 规范取消 Mcp-Session-Id 后，旧版 2025 客户端还能正常连接吗？

可以平滑兼容，但部署策略取决于你是否还需要支持旧客户端。官方 Python SDK v2（`mcp>=2.2`）与 TypeScript SDK v2 的服务端均内置**双代际协议自动协商**：当请求头携带 `MCP-Protocol-Version: 2026-07-28` 时走原生无状态路径，任意副本均可轮询响应；当老客户端仍走 `2025-11-25` 及更早版本的 `initialize` 握手流程时，服务端会自动路由到 Legacy 兼容分支。此时若集群部署多副本，针对旧流量你需要在负载均衡层开启按 `Mcp-Session-Id` 的粘性会话，或显式开启 `stateless_http=True`（注意该开关仅对旧版流量生效，且会放弃旧版 SSE 反向推送通道）。

### 企业内网接入 MCP Server 时，为什么规范明令禁止 Token Passthrough（令牌透传）？

令牌透传指的是 MCP Server 既不校验入站 Access Token 的受众（`aud`）是否是自己，又直接把这个 Token 原样转发给下游业务 API。这在企业安全体系中会引发三大连锁风险：第一，**彻底破坏 OAuth 2.1 受众隔离**，攻击者拿其他低敏感系统的合法令牌就能冒充调用核心 MCP 工具；第二，**触发 Confused Deputy（困惑代理人）越权**，下游 API 误以为请求经过了网关信任校验从而绕过限流、风控与独立审计；第三，**权限放大失控**，客户端原本只应获得有限工具能力，透传后却间接拥有了整张下游令牌的全部接口权限。合规做法是强制启用 RFC 8707 `aud` 精确校验，并让 MCP Server 使用独立隔离的下游服务凭据或专属授权通道访问后端系统。
