---
layout: post
title: "MCP 协议实战（三）：Python SDK v2 上手实战——从零写出结构化 MCP Server"
date: 2026-12-09 10:00 +0800
author: onecoder
comments: true
slug: mcp-series-03-python-sdk-v2-server-hands-on
categories: ["AI工程", "MCP 协议实战系列"]
series: "MCP 协议实战系列"
series_order: 3
tags: ["AI", "MCP", "Python", "Agent", "AI工程"]
description: "《MCP 协议实战系列》第 3 篇：基于官方 MCP Python SDK v2（v2.3.0），大白话讲透 MCPServer 替代 FastMCP、进程级 lifespan 复用连接池、Pydantic 自动生成 outputSchema 双通道、Resource/Prompt 分工及 ToolError 模型自纠实战。"
---

前两篇我们看清了 MCP 发什么消息、走哪条通道。今天正式写代码，可很多人照着网上教程刚敲完第一行就踩坑：**装了新版 SDK（Software Development Kit，官方开发工具包）后 `FastMCP` 直接报错找不到；切到无状态模式后数据库连接频频告急；工具返回一长段文字，前端没法稳定渲染卡片。**

下面直接基于官方 **MCP Python SDK v2**（当前稳定版 `v2.3.0`，支持 `2026-07-28` 规范），沿用“订单查询”主线，6 分钟写透一个结构规范、可直接上线的 MCP Server：

> 📚 **《MCP 协议实战系列》连载目录**
> - **第 1 篇**：[MCP 协议实战（一）：为什么它是 AI 生态的 USB-C？三层架构与三大原语精讲](/mcp-model-context-protocol-architecture-and-server-guide/)
> - **第 2 篇**：[MCP 协议实战（二）：传输层演进全解——从 stdio、HTTP+SSE 到无状态 Streamable HTTP](/mcp-series-02-transport-stdio-to-stateless-streamable-http/)
> - **第 3 篇（本文）**：MCP 协议实战（三）：Python SDK v2 上手实战——从零写出结构化 MCP Server
> - **第 4 篇（预告）**：MCP 协议实战（四）：企业级 OAuth 2.1 鉴权、Nginx 无缓冲部署与安全避坑清单

<!--more-->

## 一、照老教程为何跑不通？`FastMCP` 升级 `MCPServer` 的三大重构

网上大量旧教程一上来就 `from mcp.server.fastmcp import FastMCP`，还要把 `port=8000`、`stateless_http=True` 塞进初始化参数里。现在执行 `pip install mcp`（或 `uv add mcp`）默认安装 2.x 后，运行立刻报 `ModuleNotFoundError`。

官方大刀阔斧重构的根本原因很直接：旧版把**“业务能力定义”**和**“网络部署方式”**死死绑在同一个构造函数里，导致同一份代码想本地走 `stdio` 调试、单测跑内存、线上开无状态 HTTP 时，反复改初始化代码极易出错。v2 将两者彻底解耦，核心变化就三条：

| 对比维度 | 旧版 v1.x（维护期） | 新版 v2.x（推荐，如 v2.3.0） | 核心收益 |
| :--- | :--- | :--- | :--- |
| **主类名与导入** | `from mcp.server.fastmcp import FastMCP` | `from mcp.server import MCPServer` | 统一官方主入口，避免与社区同名包混淆 |
| **传输参数位置** | 写在 `FastMCP(host=..., stateless_http=True)` | 统一移至 `mcp.run(...)` / `streamable_http_app(...)` | 构造器只管业务身份与生命周期，按需切传输层 |
| **上下文与并发** | `mcp.get_context()` 隐式读取；同步 `def` 卡死并发 | 参数显式声明 `ctx: Context`；同步 `def` 自动进线程池 | 依赖透明好单测，普通同步查库不再阻塞其他请求 |

两个顺手避坑的小细节：一是 `MCPServer(...)` 位置参数新增了 `title` 与 `description`，传系统说明务必写关键字 `instructions="..."`；二是协议异常 `McpError` 已更名为 `MCPError`（直接 `from mcp import MCPError`）。

---

## 二、无状态高并发怕打爆库？进程级 `lifespan` 一次建连全站复用

入口理顺后，马上遇上性能痛点。上一篇开启无状态模式（`stateless_http=True`）后每条请求彼此独立：如果每次查单现连数据库，并发一高瞬间打爆连接数；即便旧版 v1 用了 **`lifespan`（生命周期钩子，大白话就是“开业前准备连接池、打烊时清理收尾的固定流程”）**，无状态模式下仍是**每来一次 HTTP 请求就重新进出一次**，根本没复用。

v2 把 Streamable HTTP 下的 **`lifespan` 改为进程启动时只执行一次**：`yield` 前建好数据库连接池并装进强类型容器 `AppCtx`，交给框架托管给全站请求共用；服务退出时在 `finally` 里优雅释放连接。

工具、资源、提示词只需在形参里加一句 `ctx: Context[AppCtx]`，就能通过 `ctx.request_context.lifespan_context` 直接取用连接池。框架会自动隐藏 `ctx`，绝不会暴露给大模型乱传。

---

## 三、告别正则抠文字：Pydantic 返回值自动生成 `outputSchema` 双通道

连接池稳了，痛点轮到“数据返回”。过去工具常返回一句纯文本（如 `"订单 ORD-8891 已支付，2500 元"`），大模型读起来没问题，但前端想画订单卡片或下游程序想汇总金额时，只能靠脆弱的正则去抠字，文案改一个字就报错。

v2 给出极简方案：**函数的返回值类型标注，直接就是 `outputSchema`（输出结构说明书）**。用 **Pydantic（Python 主流数据定义与校验库）** 定义 `OrderInfo(BaseModel)`，工具标注 `-> OrderInfo`，SDK 自动完成三件事：
1. **自动发布契约**：`tools/list` 清单自带标准输出结构，前端和客户端未调用先知晓字段；
2. **双通道同时落位**：一次 `return OrderInfo(...)`，同时填充 `content`（序列化文本，给大模型对话）与 `structured_content`（规整字典，给前端/程序直接取值）；
3. **出站自动安检**：上游数据若漏字段或类型错乱，发回前直接拦截报错，防止脏数据误导模型。

同理，入参套一层 `Annotated[str, Field(description="...")]` 就能声明描述与范围约束，非法参数连函数体都进不去就被框架退回。

---

## 四、各司其职与模型自纠：Resource、Prompt 与 `ToolError`

很多新手把一切都硬写成 `@mcp.tool()`，导致上下文塞满工具、费 Token 又易误触发写操作。延续第 1 篇的三大原语分工，v2 里让各自干擅长的事：
- **Resource 模板（`@mcp.resource("orders://{order_id}/snapshot")`）**：供 AI 软件按需拉取的**只读背景资料**。`{order_id}` 是 **URI 模板（带占位符的资源地址）**，占位符与函数形参必须同名（写错在导入启动阶段直接报错）；查无此单时抛 `ResourceNotFoundError`，SDK 自动转成标准错误码 `-32602` 并附带 URI。
- **Prompt SOP（`@mcp.prompt()`）**：把团队 **SOP（Standard Operating Procedure，标准作业流程）** 做成用户一键点选的排查指令，新人也能按统一规范查错。

至于工具执行出错，**千万别直接 `return "查不到订单"`**——那会让 `is_error` 保持 `False`，大模型和界面会误以为查询成功！v2 将工具异常清清楚楚划成三条通道：
1. **`raise ToolError("原因+建议")`（最常用）**：请求正常返回但标 `is_error=True`，提示语放进 `content`。大模型读到后立刻知道“漏了 `ORD-` 前缀”，自己改对单号重试——**一行 `raise` 白得一个会自纠的 Agent**，服务端只记一条清爽 `INFO` 日志；
2. **`raise MCPError(code, message)`**：顶层 JSON-RPC 硬拒收，交给宿主软件处理，不给模型看（适合缺能力或非法请求）；
3. **其他未捕获异常（如 `KeyError`）**：视为意外崩溃，SDK 自动**脱敏**，对外仅回 `Error executing tool <name>` 防泄露内部信息，完整堆栈留给服务端 `ERROR` 日志排查。

选型一句话：**换个更聪明的模型重试能解决吗？能 → `ToolError`；不能 → `MCPError`。**

---

## 五、实战闭环：两段可运行代码走通全链路

本地安装最新 v2 SDK（`uv add mcp` 或 `pip install "mcp>=2.0"`）。下面 `order_server.py` 将 `MCPServer`、进程级 `lifespan`、`OrderInfo` 结构化输出、`ToolError` 自纠、只读资源模板与排查 SOP 全部串成完整服务：

```python
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Annotated
from mcp.server import MCPServer
from mcp.server.mcpserver import Context
from mcp.server.mcpserver.exceptions import ResourceNotFoundError, ToolError
from pydantic import BaseModel, Field

@dataclass
class AppCtx:
    orders: dict[str, dict]  # 生产环境放数据库连接池或 HTTP 客户端

@asynccontextmanager
async def app_lifespan(_: MCPServer) -> AsyncIterator[AppCtx]:
    # 进程启动时建连一次，全站请求复用；退出时统一释放
    orders = {"ORD-8891": {"status": "PAID", "amount_yuan": 2500.0}}
    try:
        yield AppCtx(orders=orders)
    finally:
        orders.clear()

class OrderInfo(BaseModel):  # 返回值类型即 outputSchema（输出契约）
    order_id: str = Field(description="订单编号")
    status: str = Field(description="支付状态，如 PAID / UNPAID")
    amount_yuan: float = Field(description="订单金额（元）")

# 构造器只管服务身份与生命周期，不再混入 host/port 等传输参数
mcp = MCPServer("OrderService", version="1.0.0", lifespan=app_lifespan)

@mcp.tool(title="查询订单状态")
def query_order(
    order_id: Annotated[str, Field(description="订单号，如 ORD-8891")],
    ctx: Context[AppCtx],    # 框架自动注入，绝不会暴露给大模型
) -> OrderInfo:
    """按订单号查询实时支付状态与金额"""
    row = ctx.request_context.lifespan_context.orders.get(order_id)
    if not row:              # 抛 ToolError 返回 is_error=True，引导模型自纠
        raise ToolError(f"未找到订单 {order_id}，请确认以 ORD- 开头后重试")
    return OrderInfo(order_id=order_id, **row)

@mcp.resource("orders://{order_id}/snapshot", mime_type="application/json")
def order_snapshot(order_id: str, ctx: Context[AppCtx]) -> dict:
    """只读订单快照，供 AI 软件按需拉取背景资料"""
    row = ctx.request_context.lifespan_context.orders.get(order_id)
    if not row:
        raise ResourceNotFoundError(f"快照不存在: {order_id}")  # 自动转 -32602
    return {"order_id": order_id, **row}

@mcp.prompt(title="订单异常排查 SOP")
def troubleshoot_order(order_id: str) -> str:
    """用户手动点选的排查模板，固化团队排障步骤"""
    return f"排查订单 {order_id}：1.调 query_order 查状态；2.核金额；3.给结论。"

if __name__ == "__main__":
    # 传输参数统一放在 run()，一行启动无状态 Streamable HTTP
    mcp.run(transport="streamable-http", host="0.0.0.0", port=8000, stateless_http=True, json_response=True)
```

服务端写好后，不必急着起端口测。v2 新增的一等公民 `Client` 支持直接传入 `mcp` 实例做**零端口内存联调**（全程走真实 MCP 协议校验）。新建 `verify_client.py` 一次性走完四大验收点：

```python
import asyncio
from mcp import Client
from order_server import mcp  # 直接传入服务端实例，零端口内存联调

async def main() -> None:
    async with Client(mcp, raise_exceptions=True) as client:
        # 1. 确认 SDK 已根据 OrderInfo 自动生成 outputSchema
        tools = await client.list_tools()
        print("输出字段:", list(tools.tools[0].output_schema["properties"]))
        # 2. 正常查单：同时拿到文本 content（给模型）与字典 structured_content（给前端）
        ok = await client.call_tool("query_order", {"order_id": "ORD-8891"})
        print("双通道:", ok.content[0].text, "|", ok.structured_content)
        # 3. 传错单号：验证 ToolError 触发 is_error=True 与模型自纠提示
        bad = await client.call_tool("query_order", {"order_id": "8891"})
        print("自纠信号:", bad.is_error, "|", bad.content[0].text)
        # 4. 验证只读资源模板与 Prompt SOP
        res = await client.read_resource("orders://ORD-8891/snapshot")
        prompt = await client.get_prompt("troubleshoot_order", {"order_id": "ORD-8891"})
        print("资源/模板:", res.contents[0].text, "|", prompt.messages[0].content.text)

if __name__ == "__main__":
    asyncio.run(main())
```

执行 `python verify_client.py`（基于 `mcp 2.3.0` 实测），四个闭环全部走通：
- **契约自动生成**：打印 `输出字段: ['order_id', 'status', 'amount_yuan']`；
- **双通道到位**：`content` 返回 JSON 文本给模型，`structured_content` 返回字典给前端；
- **自纠生效**：错传 `"8891"` 返回 `is_error=True` 及“请确认以 ORD- 开头后重试”，服务端仅记一行 `INFO`；
- **资源与模板就绪**：快照返回 JSON（查不存在的单号抛 `-32602`），排查 SOP 原样渲染。运行 `python order_server.py` 即可监听 `8000` 端口对外提供无状态 HTTP 服务。

---

## 小结与下篇预告

记住今天动手实战的四条 v2 铁律：
1. **换入口拆职责**：用 `MCPServer` 管身份与 `lifespan`，传输参数和无状态开关统一交给 `run()`；
2. **连接池进 `lifespan`**：v2 在 Streamable HTTP 下启动只建连一次，通过 `ctx: Context[AppCtx]` 复用且不暴露给模型；
3. **返回值即契约**：Pydantic `BaseModel` 自动生成 `outputSchema`、出站安检与文本/字典双通道；
4. **选对异常出口**：模型重试能解的抛 `ToolError`（`is_error=True`），协议硬拒抛 `MCPError`，未知异常交给 SDK 自动脱敏。

> 👉 **下篇预告（第 4 篇，完结篇）**：无状态 MCP Server 已能跑通，但一上公网就要直面生产大考：**怎么接 OAuth 2.1 鉴权？为什么挂上 Nginx 后进度推送全卡死？默认主机头安全校验报 `421` 怎么解？** **本周五 10:00**，收官篇 **《MCP 协议实战（四）：企业级 OAuth 2.1 鉴权、Nginx 无缓冲部署与安全避坑清单》** 见！
