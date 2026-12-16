---
layout: post
title: "Agent 上下文工程（二）：KV Prefix Cache 友好型 Prompt 布局与结构化压缩实战"
date: 2026-12-16 10:00 +0800
author: onecoder
comments: true
slug: agent-context-02-kv-prefix-cache-compaction
categories: ["AI工程", "Agent 上下文工程系列"]
series: "Agent 上下文工程系列"
series_order: 2
tags: ["AI", "Agent", "KV Cache", "上下文压缩", "AI工程"]
description: "《Agent 上下文工程系列》第 2 篇：拆解静态前缀放前、动态状态放后的 KV Prefix Cache 降本提速法则，并用可运行代码讲透大体积工具输出裁剪与保留关键决策锚点的结构化压缩实战。"
---

上一篇我们用“工作、情景、语义”三层记忆帮 **Agent（智能体，能自主规划并循环调工具的 AI 程序）** 清走了桌面噪音。可真正上线后，新问题立刻找上门：**同样是 3 万 Token 上下文、跑十几轮任务，为什么别人家的 Agent 首字快两三倍、账单省七成，你的却每轮全额重算、聊久了照样撑爆窗口？**

差距藏在上下文的“排版秩序”与“瘦身姿势”里。下面 6 分钟讲透三个紧扣的工程问题：**为何开头写一行时间就会让缓存归零？“前静后动”布局怎么吃满缓存红利？工具日志太大、对话太长时，如何裁剪与结构化压缩才既保缓存、又不丢关键决策？**

> 📚 **《Agent 上下文工程系列》连载目录**
> - **第 1 篇**：[Agent 上下文工程（一）：为什么百万窗口也会“失忆”？Context Rot 与三层记忆模型](/agent-context-01-context-rot-three-layer-memory/)
> - **第 2 篇（本文）**：Agent 上下文工程（二）：KV Prefix Cache 友好型 Prompt 布局与结构化压缩实战
> - **第 3 篇（预告）**：Agent 上下文工程（三）：Structured Outputs 受限解码与 Tool Calling 生产容错
> - **第 4 篇（预告）**：Agent 上下文工程（四）：单 Agent 还是多 Agent？拆解核心编排模式与成本熔断

<!--more-->

## 一、先看账单病根：为何开头多写一行时间，缓存就归零？

先看一个线上常见翻车：工程师为了让排障 Agent 知道当前时刻，在系统提示词第一行拼了 `当前时间：2026-12-16 10:05:12 | 请求ID：req-9f3a`，后面跟着数千字规范和 20 个工具说明。结果连跑 15 轮，首字每轮苦等三四秒，账单一分未省。

根因在推理引擎的底层机制。模型处理每次请求分两步：先做 **Prefill（预填充，从头通读输入并算出注意力中间结果）**，再做 **Decode（解码，逐字吐出回答）**。为避免重复计算，推理引擎引入了 **KV Cache（键值缓存，暂存已算好的注意力矩阵）** 与 **Prefix Cache（前缀缓存，API 文档常称 Prompt Caching）**——只要新请求的**开头一连串 Token 与此前一字不差**，引擎就直接复用现成矩阵，只算末尾新增的一小截。好比复核 100 页合同，前 95 页一字未动，直接翻到第 96 页接着看即可。

这笔红利极大：按主流云厂商公开规范，OpenAI 对 **1,024 Token** 以上前缀默认自动缓存（按 **128 Token** 步进匹配），GPT-5 系列缓存输入费用直降 **90%**、**TTFT（Time To First Token，首字延迟）** 最高降约 80%；Anthropic 按 `tools → system → messages` 严格层级匹配（支持自动缓存或 `cache_control` 断点，含 5 分钟或 1 小时 **TTL，即缓存存活时间**），缓存读取同样只需原价 **0.1 倍（省 90%）**。

上面那个 Agent 为何吃不到折扣？因为前缀缓存认死理——**必须从第 0 个 Token 起逐字一致，第 1 行哪怕只改 1 秒钟，后面几万字静态规范与历史消息也会瞬间失效**。老做法常见三大“缓存杀手”：

1. **头部塞动态字段**：把秒级时间、随机 `trace_id`、实时步数放在 System Prompt 开头；
2. **每轮乱改工具清单**：`tools` 排在最前面，中途增删工具或打乱 JSON 键顺序，整条缓存立即作废；
3. **频繁回头改旧消息**：每跑一轮就顺手改写早期历史，等于亲手把刚建好的缓存前缀砸碎重来。

---

## 二、核心解法一：「前静后动 + 只追加」缓存友好布局

看清“从头严格匹配”的铁律，解法便水到渠成——把上下文按**变化频率从低到高**排成三段，让变动永远发生在尾巴上：

| 布局层级 | 位置 | 放入内容 | 变更铁律 |
| :--- | :--- | :--- | :--- |
| **静态前缀区** | 最顶部 | 工具定义、角色定位、安全红线、输出规范 | **绝对冻结**：顺序固定、字句不变、禁放时间与随机 ID |
| **只追加历史区** | 中间段 | 历史提问、模型结论、工具调用与返回轨迹 | **Append-Only（只追加）**：每轮只在末尾贴新消息 |
| **动态状态区** | 最末尾 | 当前时间、剩余步数、状态快照、本轮指令 | **每轮更新**：变动局限在最后几十字，绝不牵连前部 |

因果立竿见影：静态前缀与历史对话结成稳固的公共前缀，第 2 轮复用第 1 轮，第 10 轮复用前 9 轮；全价预填充的永远只剩末尾新添的一小截。下面用 32 行 Python 跑一遍 4 轮对照实验——总字数完全相同，仅把动态时间戳从开头移至末尾，看命中率落差：

```python
# 对比：动态时间放头部 vs 静态前缀置顶、动态状态放末尾
STATIC_PREFIX = (
    "[TOOLS] query_sql, read_log, explain_plan\n"
    "[SYSTEM] 你是生产排障 Agent，严禁写库，结论须附证据。\n"
    + "规范：查询须带 LIMIT、禁全表导出、敏感字段脱敏。\n" * 20
)


def common_prefix_len(a: str, b: str) -> int:
    """计算从第 0 字符起严格相同的公共前缀长度（模拟 Prefix Cache 命中）"""
    return next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))


def simulate(at_head: bool) -> tuple[int, int]:
    """模拟 4 轮多轮对话，统计累计发送字数与前缀缓存命中字数"""
    history, prev, sent, hit = [], "", 0, 0
    for turn in range(1, 5):
        tag = f"[RUNTIME] 时间=2026-12-16 10:0{turn}:00 | 剩余步数={5 - turn}"
        history.append(f"User(第{turn}轮): 检查 orders 表第 {turn} 批慢查询。")
        if at_head:
            prompt = f"{tag}\n{STATIC_PREFIX}\n" + "\n".join(history)        # 反例：动态时间放最前
        else:
            prompt = f"{STATIC_PREFIX}\n" + "\n".join(history) + f"\n{tag}"  # 正例：静态置顶+动态放尾
        sent += len(prompt)
        hit += common_prefix_len(prev, prompt) if prev else 0
        prev = prompt
    return sent, hit


for name, at_head in [("时间放头部（反例）", True), ("前静后动（正例）", False)]:
    s, h = simulate(at_head)
    print(f"{name} -> 发送 {s} 字符 | 命中 {h} 字符 | 命中率 {h / s * 100:.1f}%")
```

本地运行结果非常直观：
- **反例**：累计发送 3,036 字符，字符级仅重合 84 字符（**2.8%**，且仅是时间戳前半截固定字样；在真实 API 的 1,024 Token 起步门槛下，实际命中率直接为 **0%**）；
- **正例**：同样发送 3,036 字符，累计命中 **2,106 字符（69.4%）**；继续跑到十余轮后，命中率顺势冲上 90% 以上。

---

## 三、核心解法二：工具输出就地裁剪与结构化 Compaction

稳住了“前静后动 + 只追加”的队形，新矛盾随即冒头：**既然不能随便删改历史，可工具动辄吐出几千行原始日志，跑上十几轮窗口照样会被撑爆，还会重新诱发上篇讲的 Context Rot！**

老做法的两个极端都踩坑：每轮切掉最早消息（滑动窗口）既天天破坏前缀缓存、又把初始目标切丢；每轮回头改写旧工具输出同样会不断击穿缓存。生产级解法是**“入口先裁剪、旧输出攒批清、超阈值结构化折叠”**的两级防线：

### 1. 大体积 Tool Output（工具输出）就地裁剪

- **入口限流（防大于治）**：工具大结果在**写入 `messages` 前**就地裁剪——全文落盘外存，只把「头尾关键行 + 省略行数 + 外存路径句柄」放进消息，既挡掉 90% 噪音，又不破坏后续只追加前缀。
- **攒批清理旧输出（Tool Result Clearing）**：历史中已过时的旧 `tool_result`，切忌每轮零敲碎打删一点，而是**攒到阈值后一次性批量替换为极短占位符**（保留最近 2–3 轮原输出，类似 Claude 原生上下文编辑的 `clear_at_least` 门槛，确保腾出的空间足够抵消一次缓存重写成本）。

### 2. 阈值触发的结构化压缩（Structured Compaction）

当多轮对话本身逼近**窗口预算的 75%–85%**（切忌等 100% 溢出）时，触发一次 **Compaction（会话压缩，将旧历史浓缩为摘要并重启干净前缀）**。普通“请总结以上对话”最爱漏掉报错细节和**试过却行不通的排查路线**，导致 Agent 压缩后原地绕回死胡同。工程上必须强制锁定 **5 大 Decision Anchors（决策锚点）**：

1. **当前目标**：最终交付要求与安全红线；
2. **已确认事实**：经工具实证的根因与关键数据；
3. **已否决路径**：已经排雷或禁用的方案（防反复踩坑的关键）；
4. **外存句柄**：落盘日志的路径或查询 ID，需复查时随时按路径回捞；
5. **下一步计划**：紧接着要执行的动作。

前半段折叠成这 5 行高密度锚点，再**原样保留最近 2–3 轮对话**保住连贯性，随后立刻恢复“只追加”轨道重建高命中缓存。下面 50 行 Python 完整走通“入口裁剪 + 80% 阈值结构化压缩”：

```python
from dataclasses import dataclass, field


def clip_tool_output(raw: str, path: str, head: int = 2, tail: int = 2) -> str:
    """入口就地裁剪：超长工具输出仅留头尾关键行与外存路径，原文落盘防撑爆窗口"""
    lines = raw.strip().splitlines()
    if len(lines) <= head + tail + 1:
        return raw.strip()
    return "\n".join([*lines[:head], f"...[已裁剪 {len(lines) - head - tail} 行，原文见：{path}]...", *lines[-tail:]])


@dataclass
class ContextManager:
    budget: int = 380             # 窗口预算上限（生产按模型 Token 阈值如 80% 设定）
    keep_recent: int = 2          # 压缩时原样保留最近 2 条消息，维持动作连贯
    msgs: list[dict[str, str]] = field(default_factory=list)

    def add_tool(self, tool: str, raw: str, path: str) -> None:
        """工具结果入窗前先裁剪，之后保持只追加以护住 Prefix Cache"""
        self.msgs.append({"role": "tool", "content": f"[{tool}]\n{clip_tool_output(raw, path)}"})

    def maybe_compact(self, anchors: dict[str, str]) -> bool:
        """达到 80% 预算时触发结构化压缩：旧历史折为 5 大决策锚点 + 保留近期原文"""
        if sum(len(m["content"]) for m in self.msgs) < int(self.budget * 0.8):
            return False
        # 生产环境由模型按模板抽取 5 大锚点，避免自由摘要漏掉“已否决路径”
        summary = "\n".join(f"- {k}：{v}" for k, v in anchors.items())
        self.msgs = [{"role": "assistant", "content": f"[结构化压缩锚点]\n{summary}"}] + self.msgs[-self.keep_recent:]
        return True


if __name__ == "__main__":
    mgr = ContextManager(msgs=[{"role": "user", "content": "排查 orders 表慢查询并给出索引方案"}])
    huge_log = "\n".join(f"2026-12-16 WARN slow_sql #{i:03d} orders full_scan=800w" for i in range(1, 81))
    mgr.add_tool("read_log", huge_log, "/var/logs/slow.log")
    mgr.msgs.extend([
        {"role": "assistant", "content": "已排除缓存穿透（命中率 99%），主因全表扫描。"},
        {"role": "tool", "content": "[explain] type=ALL, rows=8021400, key=NULL"},
        {"role": "assistant", "content": "确认缺 (user_id, created_at) 联合索引。"},
        {"role": "user", "content": "请评估在线 DDL 锁表风险并给变更清单。"},
    ])
    before = sum(len(m["content"]) for m in mgr.msgs)
    fired = mgr.maybe_compact({
        "目标": "输出 orders 表安全加索引方案", "已确认": "全表扫描 800 万行，缺联合索引",
        "已否决": "排除缓存穿透与直连生产库修改", "外存句柄": "/var/logs/slow.log",
        "下一步": "评估在线 DDL 风险并生成变更清单",
    })
    print(f"原始日志 {len(huge_log)} -> 裁剪后 {before} -> 触发压缩={fired} -> 压缩后 {sum(len(m['content']) for m in mgr.msgs)}")
```

本地跑通后，整条降本瘦身闭环清晰验证：
- **入口挡掉 90% 噪音**：4,159 字符原始日志入窗即被裁为头尾关键行与外存路径，多轮累积仅 **397 字符**；
- **达阈值精准折叠**：跨过 80% 红线（304 字符）触发压缩，上下文再降至 **181 字符**，完整守住“已排除缓存穿透、禁直连生产库、外存路径”等决策锚点；
- **压缩即重建缓存**：压缩后以“1 条锚点 + 最近 2 条原文”为新基座，后续恢复只追加，兼顾不失忆、低延迟与高命中。

---

## 小结与下篇预告

三句话收拢今天的因果主线：

1. **前静后动护缓存**：前缀缓存从第 0 个 Token 严格匹配，固定工具与指令置顶、历史只追加、动态时间放末尾，稳吃最高 90% 缓存红利；
2. **输出先裁再攒批清**：超大工具结果入窗前裁剪并留外存句柄，过时旧结果攒够阈值再批量清理，不反复击穿缓存；
3. **阈值触发锚点压缩**：逼近 75%–85% 预算时按五大决策锚点做结构化 Compaction，留住“做过什么、避开什么”再继续追加。

> 👉 **下篇预告**：上下文省了钱、瘦了身、稳住了记忆，上线调接口却常遇另一种崩溃——**模型突然吐出缺逗号的半截 JSON、瞎编工具参数，把下游服务干挂怎么办？** 下篇 **《Agent 上下文工程（三）：Structured Outputs 受限解码与 Tool Calling 生产容错》**，从底层解码约束到生产兜底一次讲透。
