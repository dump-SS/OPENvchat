# pi 改造方案（阶段 0 产出）

> 基于 pi 仓库 2026-10 浅克隆版（packages 版本 1.4.0）。**先读了一个重要事实：GOAL 第 7 节的文件表对应旧版仓库结构，现行结构已变**，下表是对照：

| GOAL 里的路径 | 现实位置 | 处置 |
|---|---|---|
| `packages/ai/src/api-registry.ts` | 已重构进 `packages/ai/src/compat.ts`（全局 registry）+ `models.ts`（provider 工厂） | 用 compat 入口 |
| `packages/agent/src/harness/*` | **不存在**。system-prompt / session / compaction 全在 `packages/coding-agent/src/core/` 下 | coding-agent 按 GOAL 全删 → 这三件自写轻量版 |
| `packages/agent/src/harness/tools/`、`skills.ts` | 在 coding-agent 里 | 不引入，天然"删"了 |
| `packages/agent/src/agent-loop.ts`、`agent.ts`、`types.ts` | 位置没变 | 按计划用 |

结论：**pi-agent-core（packages/agent）+ pi-ai（packages/ai）以 npm 依赖直接嵌入，不 fork**。要删的东西（tools/skills/CLI）根本不安装（coding-agent 不装），比"fork 再砍"更干净。

---

## 1. agent-loop 双循环：删什么、留什么

结构：外层循环管 follow-up/续跑，内层循环管 tool 调用 + steering 消息。

**关键发现：不需要删任何代码。** 内层循环的继续条件是 `hasMoreToolCalls || pendingMessages.length > 0`。只要：

- `AgentContext.tools` 为空数组（不注册任何工具）
- 不配置 `getSteeringMessages` / `getFollowUpMessages`

则模型响应一次 → 无 toolCall → 内层立即退出 → 外层无 follow-up → 循环结束。**双循环退化成"单次 LLM 调用 + 完整流式事件协议"**，这正是我们要的。

**"删掉 tool 循环后还能不能跑？"——能。** 机制：tool 执行分支的进入条件是 `message.content` 里存在 `type: "toolCall"` 的块；不给模型声明工具，OpenAI 兼容端点不会返回 tool_calls，分支永远走不到。即使模型幻觉输出 toolCall 文本也没关系（那只是普通文本，会被清洗层处理）。

**留的部分**（全部白拿）：
- 流式事件协议（`message_start/update/end`）→ 直接驱动 UI"正在输入"→ 分条显示
- `stopReason: "error"` 的编码方式 → 错误只进日志、界面当她没回，天然满足红线②
- `finishTurn` / `prepareRequest` 钩子 → 调度器注入"她此刻状态"的挂点（6.12）
- `transformContext` 钩子 → compaction 挂点

**使用方式**：不走 `Agent` 类（它自带 steering/followUp 队列，用不上），直接用低层 `runAgentLoop(prompts, context, config, emit, signal, streamFn)`。config 里 `convertToLlm` 必须给（AgentMessage→LLM Message 的转换是我们控制上下文的抓手）。

## 2. system prompt → 分层身份注入

pi 的机制：`Context.systemPrompt` 被 `normalizeContext()` 折叠成 leading SystemMessage；AgentState.systemPrompt 也是从 transcript 首条 system 消息回放。

改造：**不动 pi，在外面写一个 `assemblePrompt(character, world, runtimeState)` 装配器**，按 6.11 的分层顺序拼一个字符串，作为 `context.systemPrompt` 传入：

```
关系.md → SOUL → 此刻 → 日程 → 空间 → 日本用语 → 生活名词 → 日常 → MEMORY → 未读 → 状态摘要(动态) → 输出格式约束(6.2 正例)
```

- 静态层（角色+世界文件）启动时读一次，缓存内容
- 动态层（状态摘要：在场/情绪/她那边现在几点/深夜窗口标记）**每次调用现拼**，进 `prepareRequest` 或直接每次重建 context
- 预算控制（16k）：按层算字符数（中文≈1字1token 粗估），超了从尾部砍（MEMORY/生活名词先压）

## 3. session 存储 ↔ 记忆系统

事实：pi-agent-core **没有** session 持久化（那是 coding-agent 的）。自写，反而简单：

- `sessions/<角色>/<日期>.jsonl`：每行一条 `{role, content, ts, kind}`（kind: chat/recall/quote…）
- 聊天上下文 = 启动时加载最近 N 条 jsonl → 转 AgentMessage
- MEMORY.md 是**慢记忆**，不进消息流，只进 system prompt 分层；由记忆提取模块（6.4）在会话暂停 30 分钟后用轻量 LLM 调用提取、**只追加**（红线允许的写法）
- `未读.md` / `待回.md` 是调度器的工作文件（队列去重 / delayed 队列）

## 4. compaction 触发规则

不搬 coding-agent 的 compaction。自写，挂在 `transformContext`：

- 触发：估算上下文超过预算的 70% 时
- 动作：把最早的一段对话用配置的同一个模型做一次"压缩调用"，规则按 GOAL 6.11——保留关系进展/承诺/情绪节点/说定的计划，丢日常闲聊；产出一段摘要文本缓存到 `sessions/<角色>/summary.md`，下次拼在 system prompt 尾部
- 频控：每角色每天最多压一次（省钱）

## 5. 自定义 OpenAI 兼容 provider（不绑厂商）

**这是最省事的一点：连注册都不需要。** pi 的 `Model` 是普通数据对象，`openai-completions` API 实现直接读 `model.baseUrl` 建 OpenAI SDK 客户端（deepseek provider 就是这么接的：`baseUrl + openAICompletionsApi()`）。

```ts
// 运行时从接入页配置（6.13）构造，全程无厂商硬编码
const model: Model<"openai-completions"> = {
  id: cfg.modelId,            // 用户填什么是什么
  name: cfg.modelId,
  api: "openai-completions",
  provider: "user-configured",
  baseUrl: cfg.baseUrl,       // https://api.deepseek.com 也好，别的也好
  input: ["text"],
  reasoning: false,
  contextWindow: cfg.contextK * 1024,
  maxTokens: 4096,
  cost: { tiers: [] },
};
// 调用：compat 的 streamSimple(model, ctx, { apiKey: cfg.apiKey })
```

- 调用入口：`@earendil-works/pi-ai/compat` 的 `streamSimple()`（自带 api-registry 分发 + 环境变量 key 回退，key 我们显式传，不用环境变量）
- 配置未填：构造前拦截，UI 给"请先配置"，不发起调用（红线①）
- **mock 模式**：pi-ai 自带 `registerFauxProvider()`（faux.ts），UI 开发/自动化自检全部走 faux，真端点只留给验收测试——省配额

## 6. 落地形态（结合已确认的架构决策）

- 运行时（agent loop + pi-ai + 调度器 + 文件读写）跑在**本地 Node 服务**里（今晚浏览器模式的宿主；未来 Tauri 化时可整体平移进 WebView 或转 sidecar，运行时核心是纯 TS 模块、不绑传输层）
- 前端 = 纯 UI（React），与运行时之间只有一条 WebSocket 消息协议
- 错误红线落地：运行时捕获所有 provider 错误 → 写 `logs/runtime.log` → 不向前端发任何事件（她的状态就是"没回"）

## 7. 风险与绕过预案

| 风险 | 预案 |
|---|---|
| pi-ai 依赖树重（anthropic/aws/google SDK 全家桶）导致安装慢/失败 | 降级：自写 ~100 行 OpenAI 兼容 SSE 客户端直连，pi-agent-core 也不用，loop 自写。记简报 |
| `deepseek-flash` 模型名可能不存在 | 测试连接按钮实测；404 就换 `deepseek-chat` 试一次（配置页可改，不算硬编码） |
| pi-ai 的 openai SDK 流式在某些兼容端点抽风 | 降级 non-stream 模式，前端用定时器模拟打字节奏 |
