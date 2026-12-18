---
layout: post
title: "Agent 上下文工程（三）：Structured Outputs 受限解码与 Tool Calling 生产容错"
date: 2026-12-18 10:00 +0800
author: onecoder
comments: true
slug: agent-context-03-structured-outputs-tool-reliability
categories: ["AI工程", "Agent 上下文工程系列"]
series: "Agent 上下文工程系列"
series_order: 3
tags: ["AI", "LLM", "Structured Outputs", "Function Calling", "AI工程"]
description: "《Agent 上下文工程系列》第 3 篇：拆解靠 Prompt 祈祷输出合法 JSON 必然翻车的根因，讲透受限解码（FSM/CFG）如何 100% 锁死 Schema，以及参数校验、幂等防重与幻觉兜底重试中间件实战。"
---

前两篇我们用三层记忆治好了 **Agent（智能体，能自主规划并循环调工具的 AI 程序）** 的“失忆”，又用前缀缓存与结构化压缩打下了账单。可上线接真实业务接口后，最让后端头疼的事故立刻浮出水面：**提示词里明明反复强调“只准返回纯 JSON、不许带任何废话”，白天测试百发百中，凌晨三点模型还是突然多套了一层 Markdown 代码块围栏、把整数金额写成 `"199元"`，甚至编造假订单号、超时重试连退两次款。**

病根不在提示词不够严厉，而在你把**确定性的接口契约**押注在了**概率生成**上。下面 6 分钟讲透三个紧扣的工程问题：**为什么靠 Prompt 祈祷合法 JSON 必然翻车？Structured Outputs 受限解码如何从底层 100% 锁死格式？锁死格式之后，Tool Calling 还需要哪三道容错防线才能在生产兜底？**

> 📚 **《Agent 上下文工程系列》连载目录**
> - **第 1 篇**：[Agent 上下文工程（一）：为什么百万窗口也会“失忆”？Context Rot 与三层记忆模型](/agent-context-01-context-rot-three-layer-memory/)
> - **第 2 篇**：[Agent 上下文工程（二）：KV Prefix Cache 友好型 Prompt 布局与结构化压缩实战](/agent-context-02-kv-prefix-cache-compaction/)
> - **第 3 篇（本文）**：Agent 上下文工程（三）：Structured Outputs 受限解码与 Tool Calling 生产容错
> - **第 4 篇（预告）**：Agent 上下文工程（四）：单 Agent 还是多 Agent？拆解核心编排模式与成本熔断

<!--more-->

## 一、先看病根：为何靠 Prompt “祈祷”合法 JSON 必然翻车？

设想一个常见电商售后 Agent：用户申请退款，模型要输出工单 JSON，或通过 **Tool Calling（工具调用，也称 Function Calling，让模型按约定参数调用外部函数）** 触发 `refund_order`。最初大家习惯在提示词里狂加红线：“只能输出纯 JSON、严禁 Markdown 标记、严禁缺字段”。

一旦放量到生产，这种“软劝说”几乎注定翻车，卡点就在三处：

1. **大模型的本质是概率采样**：模型吐字依靠 **Next-Token Prediction（下一词元概率预测，根据前文给词表里每个候选字词打分再抽样）**。哪怕单步守规成功率高达 99%，一条 10 步的 Agent 链路全程不出错的概率也会跌到约 90%——每天一万单就是上千次解析异常。
2. **早期 JSON Mode 管形不管神**：早年的基础 JSON 模式只保证输出能被 `json.loads` 吞下，却不约束内部结构。模型照样可以把 `order_id` 写成 `orderId`、把数字 `199` 变成字符串 `"199"`，或漏掉必填键，下游反序列化照样崩。
3. **正则清洗与无脑重试治标不治本**：代码里硬抠 `{...}` 再报错重答，不仅拉高延迟和账单，模型一旦在长对话里陷入格式惯性，连重三次照样错。

下游微服务要的是“硬契约”，而非“大概率没错”。想彻底消除解析崩溃，约束必须前移到模型吐字的底层。

---

## 二、核心解法一：受限解码（FSM / CFG）如何 100% 锁死 Schema？

工程界给出的硬解法叫 **Structured Outputs（结构化输出，强制模型按指定结构生成回复）**，背后的核心机制是 **Constrained Decoding（受限解码，在模型每吐一个字词前先套上语法过滤器）**。

打个大白话比方：**写提示词像口头叮嘱填表人“金额栏只写数字”；受限解码则是直接在表格上扣一块硬质镂空模板——笔尖移到金额栏时，模板只留了数字孔位，想写汉字根本落不下笔。**

拆到推理引擎的每一步解码里，闭环非常清晰：

1. **先编译语法规则**：引擎把你的 **JSON Schema（JSON 结构说明书，严格规定字段名、类型与必填项）** 编译成确定性规则机——固定字段、枚举与正则常用 **FSM（有限状态机，按当前位置跳转校验下一步合法字符）**；涉及任意层级嵌套对象或数组时，则用 **CFG（上下文无关文法，借助栈结构跟踪嵌套配对的语法规则）**。
2. **吐字前做掩码屏蔽（Logit Masking）**：模型每步会算出词表里所有候选词元的原始打分 **Logits（原始概率打分）**。引擎询问状态机“当前哪些词元合法”，把所有**非法词元的打分直接抹成负无穷 `-∞`**（换算成概率就是绝对的 0%）。
3. **只在合法集合内采样**：模型只能从留下的合法候选里选下一个词元，直到完整闭合整段 JSON。

目前云端 API 与开源推理引擎都已将其标准化：

- **云端 API**：OpenAI 在回复格式（`text.format` / `response_format`）和函数调用工具定义里统一提供 **`strict: true`**；Anthropic Claude 也提供 `output_config.format` 与工具级 `strict: true` 严格模式。两者的共同硬要求是：每个对象必须声明 **`additionalProperties: false`**（禁止模型私自加字段）并明确必填项（OpenAI 要求所有属性列入 `required`，可选字段用 `["string", "null"]` 表示可空）。首次编译 Schema 略有开销，服务端缓存复用后日常几乎零额外延迟。
- **开源自建推理**：vLLM 等引擎借助 **XGrammar**、**llguidance** 等后端直接在推理层编译 JSON Schema 并缓存掩码，同样实现确定性合规。

下面 23 行纯 Python 演示受限解码核心一步——**当模型原本最想先输出 Markdown 围栏时，状态机掩码如何把它瞬间拦死**：

```python
import math

# 模型在“输出 JSON 开头”时对 4 个候选词元的原始打分（Logits）
FENCE = "`" * 3 + "json"  # 常见翻车元凶：模型擅自多套一层 Markdown 围栏
RAW_LOGITS = {
    FENCE: 4.2,       # 原始得分最高，自由采样必选它
    "好的，": 3.1,    # 次高分：先客套再给数据
    "{": 2.4,         # 唯一符合对象 Schema 起始状态的合法词元
    "[": 0.5,         # 数组开头，与期望对象不符
}
ALLOWED_AT_START = {"{"}  # 状态机（FSM）在“对象起始”状态只放行 "{"


def constrained_pick(logits: dict[str, float], allowed: set[str]) -> str:
    """受限解码：非法词元打分抹为负无穷（概率归零），仅在合法集合内采样"""
    masked = {tok: (s if tok in allowed else -math.inf) for tok, s in logits.items()}
    return max(masked, key=masked.get)


free_tok = max(RAW_LOGITS, key=RAW_LOGITS.get)
strict_tok = constrained_pick(RAW_LOGITS, ALLOWED_AT_START)
print(f"自由解码：{free_tok!r}（分 {RAW_LOGITS[free_tok]}）-> json.loads 报错")
print(f"受限解码：{strict_tok!r}（非法置 -inf）-> 100% 锁定合法结构")
```

运行结果一目了然：自由采样下 4.2 分的围栏直接胜出并击穿下游解析；套上掩码后，非法候选归零，合法起始符 `{` 100% 确定性胜出。

---

## 三、关键转折：锁死格式后，Tool Calling 为何照样翻车？

开了 `strict: true`，解析异常清零了，但上线跑一周往往还会踩中三颗更隐蔽的雷。根因一句话：**受限解码只管“格式合法”，管不了“语义真实”与“执行安全”。**

1. **合法格式里的“幻觉参数”与截断**：`order_id` 是字符串、`amount` 是整数，完全符合 Schema，可模型把真实单号 `ORD-1001` 幻觉成库里不存在的 `ORD-9999`，或把退款额写成大于实付的 `9999`；同时官方也强调，输出触及 `max_output_tokens` 截断（`incomplete`）或触发安全拒答（`refusal`）时，业务代码仍须先判状态再解析。
2. **超时重试引发“重复退款”**：财务接口其实已扣款成功，只是返回超时；Agent 忠实重试一次 `refund_order`，同一笔订单立刻退两次钱。
3. **原样塞回异常堆栈诱发死循环**：工具报错后把几十行原始堆栈塞进上下文，模型看不懂怎么修正，带着错参反复重试烧光 Token。

因此，模型参数与真实业务接口之间必须加一层 **Tool Guard（工具容错中间件）**，守牢三道防线：

| 生产防线 | 拦截哪类翻车 | 工程落地动作 |
| :--- | :--- | :--- |
| **1. 业务语义校验** | 格式对但值荒谬（假单号、越界金额） | 核对真实业务状态与合法值范围，拦下幻觉参数 |
| **2. 幂等键防重** | 超时重试引发重复退款、重复写入 | 写操作强制带 **Idempotency Key（幂等键，用业务唯一标识确保重复请求只生效一次）** |
| **3. 可行动纠偏 + 有界重试** | 看不懂报错堆栈或陷入死循环 | 返回“错在哪 + 允许值”的精炼提示；连续错超 2 次立即熔断转人工 |

---

## 四、动手闭环：43 行 Python 跑通 Tool Calling 生产容错中间件

下面用纯 Python 标准库把三道防线串成闭环，模拟售后 Agent 连续 3 次退款调用：**先传幻觉单号 `ORD-9999` → 被拦并收到清晰纠偏提示 → 改传真单号成功落账 → 超时用同一幂等键重发，验证绝不二次扣款**：

```python
from dataclasses import dataclass, field


@dataclass
class ToolGuard:
    """Tool Calling 容错中间件：语义校验 + 幂等防重 + 有界纠偏熔断"""
    orders: dict[str, int] = field(default_factory=lambda: {"ORD-1001": 199})  # 订单库：单号->实付额
    idem_cache: dict[str, dict] = field(default_factory=dict)  # 幂等键缓存：防重复退款
    failures: dict[str, int] = field(default_factory=dict)     # 按任务累计参数报错次数
    max_retries: int = 2                                       # 纠偏上限，防死循环
    refund_exec_count: int = 0                                 # 财务接口真实执行次数

    def _reject(self, task_id: str, reason: str) -> dict:
        """累计失败次数：未超限给可行动纠偏提示，超限熔断转人工"""
        cnt = self.failures.get(task_id, 0) + 1
        self.failures[task_id] = cnt
        if cnt > self.max_retries:
            return {"ok": False, "retryable": False, "hint": "连续参数异常，已熔断转人工。"}
        return {"ok": False, "retryable": True, "hint": f"{reason}（第 {cnt}/{self.max_retries} 次纠偏）"}

    def invoke_refund(self, task_id: str, order_id: str, amount: int, idem_key: str) -> dict:
        # 防线 1：业务语义校验（Schema 管不了单号真假与金额越界）
        if order_id not in self.orders:
            valid = "、".join(self.orders.keys())
            return self._reject(task_id, f"订单 {order_id} 不存在，请从有效单号（{valid}）中选择")
        paid = self.orders[order_id]
        if not (0 < amount <= paid):
            return self._reject(task_id, f"退款额 {amount} 越界，须在 1~{paid} 元内")
        # 防线 2：写操作幂等防重（同幂等键直接返原回执，绝不二次扣款）
        if idem_key in self.idem_cache:
            return {**self.idem_cache[idem_key], "replayed": True}
        # 校验通过，执行真实退款并落库幂等回执
        self.refund_exec_count += 1
        receipt = {"ok": True, "order_id": order_id, "refunded": amount, "replayed": False}
        self.idem_cache[idem_key] = receipt
        return receipt


if __name__ == "__main__":
    guard = ToolGuard()
    for label, oid, amt in [("第1次(幻觉单号)", "ORD-9999", 199), ("第2次(纠偏成功)", "ORD-1001", 199), ("第3次(超时重发)", "ORD-1001", 199)]:
        print(f"{label} -> {guard.invoke_refund('task-A', oid, amt, 'idem-1001')}")
    print(f"财务退款接口真实执行次数：{guard.refund_exec_count} 次")
```

本地运行后，整条生产容错闭环清晰落地：

- **第 1 次拦下幻觉并引导自愈**：返回 `ok=False, retryable=True` 及明确提示“订单 ORD-9999 不存在，请从有效单号（ORD-1001）中选择（第 1/2 次纠偏）”，不甩原始堆栈；若连续错超 2 次，`_reject` 直接返回 `retryable=False` 熔断转人工；
- **第 2 次纠偏落账**：模型改传 `ORD-1001` 成功退款，返回 `replayed=False`；
- **第 3 次超时重发零重复扣款**：相同 `idem-1001` 命中幂等缓存直接返原回执（`replayed=True`），最终打印 `财务退款接口真实执行次数：1 次`。

---

## 小结与下篇预告

三句话收拢今天的因果闭环：

1. **告别软提示词祈祷**：概率采样叠加多步链路，靠 Prompt 或基础 JSON 模式在生产必然翻车；
2. **底层受限解码锁格式**：用 Structured Outputs（`strict: true` + `additionalProperties: false`）通过 FSM / CFG 掩码屏蔽非法词元，把格式合规变成确定性保证；
3. **中间件守住语义与安全**：在业务接口前加一层容错中间件，补齐**业务语义校验、写操作幂等防重、可行动纠偏与有界熔断**三道防线。

> 👉 **下篇预告**：记忆分了层、缓存吃满了、工具调用也装上安全护栏，可面对一个跨调研、编码与审查的复杂任务时，新难题随之而来——**是把所有工具全塞给一个全能单 Agent，还是拆成多个专职 Agent 分工协作？为什么盲目上多 Agent 反而更慢、更贵、更爱互相甩锅？** 收官篇 **《Agent 上下文工程（四）：单 Agent 还是多 Agent？拆解核心编排模式与成本熔断》**，一次讲透编排模式与成本熔断。
