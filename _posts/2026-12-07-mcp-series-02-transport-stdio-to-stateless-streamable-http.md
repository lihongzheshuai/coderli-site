---
layout: post
title: "MCP 协议实战（二）：传输层演进全解——从 stdio、HTTP+SSE 到无状态 Streamable HTTP"
date: 2026-12-07 10:00 +0800
author: onecoder
comments: true
slug: mcp-series-02-transport-stdio-to-stateless-streamable-http
categories: ["AI工程", "MCP 协议实战系列"]
series: "MCP 协议实战系列"
series_order: 2
tags: ["AI", "MCP", "Streamable HTTP", "JSON-RPC", "AI工程"]
description: "《MCP 协议实战系列》第 2 篇：用大白话讲透本机 stdio 管道与 stdout 污染避坑、老 HTTP+SSE 与粘性 Session 在 K8s 下为何翻车，以及 2026-07-28 无状态 Streamable HTTP 的去握手、路由头、MRTR 与 KV Cache 确定性排序。"
---

上一篇看懂了 MCP 发的是标准 **JSON-RPC（固定字段的请求/回复信封）**，可一到落地，麻烦立刻找上门：**消息到底走哪条通道发过去？为什么本机跑得飞快，一搬到公司多台服务器上就频频报“会话失效”？**

决定消息怎么送达的这一层叫 **传输层（Transport，大白话就是送快递的交通工具）**。下面顺着完整因果链，带你 5 分钟读透 MCP 传输层的三代演进：

> 📚 **《MCP 协议实战系列》连载目录**
> - **第 1 篇**：[MCP 协议实战（一）：为什么它是 AI 生态的 USB-C？三层架构与三大原语精讲](/mcp-model-context-protocol-architecture-and-server-guide/)
> - **第 2 篇（本文）**：MCP 协议实战（二）：传输层演进全解——从 stdio、HTTP+SSE 到无状态 Streamable HTTP
> - **第 3 篇（预告）**：MCP 协议实战（三）：Python SDK v2 上手实战——从零写出结构化 MCP Server
> - **第 4 篇（预告）**：MCP 协议实战（四）：企业级 OAuth 2.1 鉴权、Nginx 无缓冲部署与安全避坑清单

<!--more-->

## 一、本机直连：`stdio` 管道与“一行 `print` 炸连接”避坑

先看个人电脑场景：你用 AI 编程软件读本地代码或查本地 SQLite。若专门开网络端口，既易撞端口，又要防网页脚本跨站偷连。

于是 MCP 为本机提供了 **`stdio`（标准输入输出，操作系统给程序自带的“文字收发管道”）**。AI 软件把 MCP Server 当 **子进程（主程序拉起的辅助进程）** 启动：AI 往 `stdin`（标准输入）写一行 JSON 请求，Server 把单行 JSON 写回 `stdout`（标准输出），用 `\n` 切分消息，零端口占用，关软件即回收。

但新手几乎都会踩同一个坑：**随手加一句 `print("服务启动")` 调试，AI 客户端瞬间断连！**

因为 `stdout` 是**唯一的协议通道**，客户端会把每一行都当严格 JSON 解析，混进一句日志就会崩溃。解药只有一条：全部调试与报错日志统一发往另一条独立通道 **`stderr`（标准错误流）**。

下面这段 Python 演示正确姿势——强绑日志到 `sys.stderr`，保证 `sys.stdout` 永远只输出纯净的单行 JSON-RPC：

```python
import json, logging, sys

# 核心避坑：将全部日志强制导向 stderr，绝不污染 stdout 协议通道
logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="[MCP] %(message)s")

def send_reply(req_id: int, text: str) -> None:
    """向 stdout 写入单行合法 JSON-RPC 回复，末尾用换行符分帧"""
    msg = {
        "jsonrpc": "2.0", "id": req_id,
        "result": {"resultType": "complete", "isError": False,  # 2026-07-28 必填结果类型
                   "content": [{"type": "text", "text": text}]},
    }
    # separators 压成紧凑单行防拆行，写完立刻 flush 刷出缓冲区
    sys.stdout.write(json.dumps(msg, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()

if __name__ == "__main__":
    logging.info("开始查单...")                # 走 stderr，仅给开发者排障看
    send_reply(1, "订单 ORD-8891 已支付")      # 走 stdout，供 AI 客户端稳健解析
```

运行后两条通道互不干扰：排查日志留在 `stderr`，纯 JSON 留在 `stdout`，连接稳如磐石。

---

## 二、远程上线：为什么老版 `HTTP+SSE` 与粘性 Session 在 K8s 下必翻车？

当公司要把订单库封装成远程服务给全员共用，线上通常会在 **K8s（Kubernetes，多机容器调度平台）** 跑多个副本（**Pod，独立容器实例**），前面挂一个普通 **轮询负载均衡器（把流量轮流派给各机器的分发口）**。

正是这种标准生产架构，让早期两代远程传输方案频频翻车：
- **2024-11-05 `HTTP+SSE`（已正式废弃）**：维护**两条连接**。先连 `GET /sse` 建长连接（**SSE，Server-Sent Events，服务端单向推送流**），服务端在内存记会话并返回专属地址；随后往 `POST /messages?sessionId=xxx` 发请求，结果绕回第一条 `GET` 流推回。
- **2025-03-26 有状态 `Streamable HTTP`**：合并成单个 `/mcp` 入口，但仍强制走 **`initialize` 握手**，并在单机内存维持 **`Mcp-Session-Id` 会话编号**。

把“靠单机内存记会话”的协议放进 K8s 集群，立刻遭遇三连击：
1. **轮询直接报错**：第 1 步握手落在 **Pod A**（会话存在 A 内存里）；第 2 步调工具被轮询派到 **Pod B**，Pod B 查无此会话直接拒收。
2. **开粘性会话（Sticky Session，强行把同一用户绑到同一机器）照样断**：滚动发版、自动缩容或 Pod 重启，内存会话瞬间清零，长连接成片断开引发重连风暴。
3. **无缘 Serverless（无服务器函数，如 Cloudflare Workers、AWS Lambda）**：按次拉起、随时休眠的平台无法长期维持会话。

```text
【旧方案：有状态 Session】              【2026-07-28：无状态 Streamable HTTP】
客户端 ─①握手─▶ Pod A (内存存Session)  客户端 ─请求1(自描述+路由头)─▶ Pod A ✓
  └───②调用─▶ 均衡器 ─▶ Pod B ❌ 报错    └───请求2(自描述+凭证)───▶ Pod B ✓
  (粘性绑定也扛不住发版与缩容)            (普通轮询 / 随时发版 / Serverless 通吃)
```

---

## 三、2026-07-28 无状态 `Streamable HTTP` 破局三板斧

吃足部署苦头后，MCP 官方在 **`2026-07-28` 正式规范** 完成无状态重构，靠三板斧彻底打通云原生部署：

### 1. 去握手、去 Session，每条请求自带“身份证”

新规范退休了强制 `initialize` 握手、`Mcp-Session-Id` 请求头、独立 `GET` 通道与 `Last-Event-ID` 断线续传。每条 `POST /mcp` 请求在 `_meta` 中自带协议版本与客户端信息（按需可先调一次可选的 `server/discover` 探能力）。服务端普通场景直接回 JSON；仅需实时报进度时，针对**当前这一条 POST** 临时开请求级 SSE 流（附加 `X-Accel-Buffering: no` 禁 Nginx 缓冲），发完即关。任意 Pod 随发随接。

### 2. `Mcp-Method` 与 `Mcp-Name` 零解析路由头（SEP-2243）

去掉会话后，企业网关撞上新痛点：**所有请求地址都叫 `POST /mcp`**。网关、限流器或 **WAF（Web 应用防火墙）** 想区分“只读列表”还是“高危退款”，以前必须反序列化整段 JSON 正文，高并发下白白烧 CPU。

`2026-07-28` 要求把关键字段**镜像到标准 HTTP 请求头**：`MCP-Protocol-Version`（协议版本）、`Mcp-Method`（方法名如 `tools/call`）、`Mcp-Name`（工具名或资源 URI，调用工具、读资源、取模板时必填）。网关瞄一眼请求头即可零解析分流与限流；服务端收到后**必须核对头部与正文一致**，篡改立刻返回 HTTP `400` 与错误码 `-32020`（`HeaderMismatch`）。

### 3. MRTR 多轮往返请求（SEP-2322）——无连接也能反问用户

没了长连接，工具跑到一半发现“大额退款需用户确认”，服务端怎么反问？答案是 **`MRTR`（Multi Round-Trip Requests，多轮往返请求）**——把“占着电话线干等”改成“寄回执单，填完再寄回”：
- **第一轮**：客户端发 `POST tools/call`（`id: 1`）；服务端不阻塞线程，直接返回 `resultType: "input_required"`，附上要问的表单（`inputRequests`）和一张**服务端签名的上下文凭证 `requestState`（防伪寄存牌）**。
- **第二轮**：AI 软件请用户确认后，发全新 `POST tools/call`（`id: 2`），带回用户回答（`inputResponses`）与原样 `requestState`。哪怕第二轮落到 **Pod C**，验签还原寄存牌照样完成并返回 `resultType: "complete"`。

---

## 四、隐形性能坑：靠“确定性排序”保住大模型 KV Cache

无状态集群稳了，压测却常撞见暗坑：连续聊了多轮，首字延迟降不下来、Token 账单也偏高。

病根在 **`tools/list` 返回顺序**。AI 软件每轮都会把工具说明书拼在提示词最开头，推理引擎靠 **KV Cache（前缀缓存，大白话就是“把算过的提示词记忆存起来，下一轮开头一字不差直接复用，省算力省钱”）** 提速。一旦 Pod A 返回 `[query_order, refund_order]`、Pod B 返回 `[refund_order, query_order]`，开头错位一字，**整段 KV Cache 瞬间失效重算！**

因此 `2026-07-28` 双管齐下：一是要求工具集未变时 **`tools/list` 按确定性固定顺序返回**（如按名称排序），确保多 Pod 输出字节一致；二是引入缓存提示（SEP-2549），在返回体附带 `ttlMs`（保鲜毫秒数，如 `300000` 即 5 分钟）与 `cacheScope`（`public` 共享 / `private` 私有），避免每轮重拉清单。

---

## 五、闭环验证：43 行代码跑通三大核心机制

下面用 43 行零依赖 Python 模拟 `2026-07-28` 无状态处理器，跑通 **路由头防伪、确定性排序与缓存提示、MRTR 两轮确认**：

```python
import hashlib, hmac

SECRET = b"cluster-shared-key"  # 集群 Pod 共享密钥，签发防伪寄存牌（零内存 Session）
TOOLS = {"refund_order": "申请退款", "query_order": "查询订单"}

def sign_state(oid: str) -> str:
    # 用 HMAC 生成防篡改 requestState，防止客户端伪造确认态
    return f"{oid}.{hmac.new(SECRET, oid.encode(), hashlib.sha256).hexdigest()[:16]}"

def rpc_err(status: int, rid, code: int, msg: str) -> tuple[int, dict]:
    return status, {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": msg}}

def handle_mcp(headers: dict, body: dict) -> tuple[int, dict]:
    method, params, rid = body.get("method"), body.get("params", {}), body.get("id")
    # 1. 核对 HTTP 路由头与正文一致，不匹配立刻回 -32020 防绕过网关
    ver = params.get("_meta", {}).get("io.modelcontextprotocol/protocolVersion")
    expected = {"MCP-Protocol-Version": ver, "Mcp-Method": method}
    if method in ("tools/call", "resources/read", "prompts/get"):
        expected["Mcp-Name"] = params.get("name") or params.get("uri")
    for k, v in expected.items():
        if headers.get(k) != v:
            return rpc_err(400, rid, -32020, f"HeaderMismatch: {k}")

    # 2. tools/list 按名称确定性排序（护住 KV Cache）并附带 5 分钟缓存提示
    if method == "tools/list":
        ordered = [{"name": k, "description": TOOLS[k]} for k in sorted(TOOLS)]
        return 200, {"jsonrpc": "2.0", "id": rid, "result": {
            "resultType": "complete", "tools": ordered, "ttlMs": 300000, "cacheScope": "public"}}

    # 3. 退款走 MRTR 两轮确认，第二轮落到任意 Pod 均可验签续跑
    if method == "tools/call" and params.get("name") == "refund_order":
        oid = params["arguments"]["order_id"]
        if "confirm" not in params.get("inputResponses", {}):  # 第一轮：释放连接并下发寄存牌
            return 200, {"jsonrpc": "2.0", "id": rid, "result": {
                "resultType": "input_required", "requestState": sign_state(oid),
                "inputRequests": {"confirm": {"method": "elicitation/create",
                    "params": {"mode": "form", "message": f"确认退款 {oid}？"}}}}}
        if not hmac.compare_digest(params.get("requestState", ""), sign_state(oid)):
            return rpc_err(400, rid, -32602, "Invalid requestState")
        return 200, {"jsonrpc": "2.0", "id": rid, "result": {
            "resultType": "complete", "isError": False,
            "content": [{"type": "text", "text": f"订单 {oid} 退款已提交"}]}}
    return rpc_err(404, rid, -32601, "Method not found")
```

跑通后三个闭环一目了然：伪造 `Mcp-Method` 触发 `-32020` 拦截；各 Pod 固定返回 `["query_order", "refund_order"]` 与 `ttlMs` 稳住 KV Cache；退款第一轮释连接、第二轮落到新 Pod 验签即过，全程零 Session。

| 传输方式 | 状态模型 | 典型场景 | 选型建议 |
| :--- | :--- | :--- | :--- |
| **`stdio`** | 本地子进程管道 | 本机 IDE、CLI 工具 | **推荐**（日志全走 `stderr`） |
| **`HTTP+SSE`（2024）** | 双端点 + 内存会话 | 遗留老系统 | **已废弃**（新项目禁用） |
| **有状态 HTTP（2025）** | 单端点 + `Mcp-Session-Id` | 过渡期旧版 SDK | **逐步迁移**（需粘性绑定） |
| **无状态 `Streamable HTTP`** | 单端点 + 自描述 + MRTR | 企业集群、K8s、Serverless | **强烈推荐**（`2026-07-28` 标准） |

---

## 小结与下篇预告

记住传输层演进的四句总结：
1. **本机用 `stdio`**：零端口直连，铁律是**日志走 `stderr`、绝不污染 `stdout`**；
2. **多机弃旧制**：`HTTP+SSE` 与 `Mcp-Session-Id` 死绑单机内存，扛不住 K8s 轮询与发版；
3. **无状态三板斧**：去握手去 Session、靠 `Mcp-Method` 与 `Mcp-Name` 零解析路由、靠 **MRTR** 带签名 `requestState` 反问用户；
4. **排序护缓存**：`tools/list` 固定顺序并带 `ttlMs` 与 `cacheScope`，守住大模型 **KV Cache** 命中率。

> 👉 **下篇预告（第 3 篇）**：传输底层打通后，**本周三 10:00** 进入实战篇 **《MCP 协议实战（三）：Python SDK v2 上手实战——从零写出结构化 MCP Server》**，手把手用官方 SDK v2 搭出可运行的无状态服务！
