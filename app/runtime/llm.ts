// LLM 接入层：pi-agent-core 循环 + pi-ai 自定义 OpenAI 兼容 provider。
// 红线①：Model 对象全部从 config/llm.json 构造，无任何厂商硬编码。
// 未配置时抛 NotConfigured（调用方拦截，UI 给"请先配置"）。

import { runAgentLoop } from "@earendil-works/pi-agent-core";
import type { AgentContext, AgentEvent, AgentLoopConfig } from "@earendil-works/pi-agent-core";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, Message, Model } from "@earendil-works/pi-ai";
import type { LLMConfig } from "./types.ts";
import { err } from "./logger.ts";

export class NotConfigured extends Error {
  constructor() {
    super("LLM 未配置");
  }
}

// OpenAI 兼容模型对象：baseUrl/key/modelId 全部来自用户配置
export function buildModel(cfg: LLMConfig): Model<"openai-completions"> {
  if (!cfg.baseUrl || !cfg.modelId) throw new NotConfigured();
  return {
    id: cfg.modelId,
    name: cfg.modelId,
    api: "openai-completions",
    provider: "user-configured",
    baseUrl: cfg.baseUrl,
    input: ["text"],
    reasoning: false,
    contextWindow: Math.max(4, cfg.contextK || 16) * 1024,
    maxTokens: 4096,
    cost: { tiers: [] },
  } as unknown as Model<"openai-completions">;
}

export function textOf(m: AssistantMessage): string {
  return m.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("");
}

export interface ChatCall {
  cfg: LLMConfig;
  systemPrompt: string;
  history: { role: "user" | "assistant"; content: string }[];
  userText: string;
  userImage?: { data: string; mimeType: string }; // 用户随消息发的图（多模态开启时进上下文）
  onFirstDelta?: () => void; // 首个增量（保留给"正在输入"节奏）
}

// 聊天回复：走 pi-agent-core 的 runAgentLoop（tools 为空 → 单轮直通，见阶段0方案第1节）
export async function chatReply(call: ChatCall): Promise<string | null> {
  const model = buildModel(call.cfg);
  const systemMsg: Message = { role: "system", content: call.systemPrompt, timestamp: 0 };
  const historyMsgs: Message[] = call.history.map((h): Message =>
    h.role === "user"
      ? { role: "user", content: h.content, timestamp: 0 }
      : { role: "assistant", content: [{ type: "text", text: h.content }], api: "openai-completions", provider: "user-configured", model: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 0 },
  );
  // 多模态：文本+图混合内容；未开多模态时忽略图（通道在，能力看配置——GOAL 6.14）
  const useImage = call.userImage && call.cfg.multimodal ? call.userImage : undefined;
  const prompt: Message = useImage
    ? {
        role: "user",
        content: [
          { type: "text", text: call.userText || "（发了一张图）" },
          { type: "image", data: useImage.data, mimeType: useImage.mimeType },
        ],
        timestamp: Date.now(),
      }
    : { role: "user", content: call.userText, timestamp: Date.now() };

  const context: AgentContext = {
    messages: [systemMsg, ...historyMsgs],
    tools: [], // 无工具：内层循环天然单轮
  };
  const config: AgentLoopConfig = {
    model,
    convertToLlm: (msgs) => msgs as Message[],
    apiKey: call.cfg.apiKey,
  };

  let first = true;
  const events: AgentEvent[] = [];
  try {
    await runAgentLoop(
      [prompt],
      context,
      config,
      (ev: AgentEvent) => {
        events.push(ev);
        if (first && (ev.type === "message_update" || ev.type === "message_end")) {
          first = false;
          call.onFirstDelta?.();
        }
      },
      undefined,
      (m, ctx, opts) => streamSimple(m, ctx, opts),
    );
  } catch (e) {
    err("llm", "agentLoop 异常", e);
    return null;
  }

  const last = [...events].reverse().find((e) => e.type === "message_end" && e.message.role === "assistant");
  if (!last || last.type !== "message_end") return null;
  const msg = last.message as AssistantMessage;
  if (msg.stopReason === "error" || msg.stopReason === "aborted") {
    err("llm", `模型返回 stopReason=${msg.stopReason}: ${msg.errorMessage ?? ""}`);
    return null;
  }
  return textOf(msg).trim() || null;
}

// 轻量单发调用：记忆提取 / 朋友圈 / 补发生成 / 测试连接
export async function callRaw(cfg: LLMConfig, systemPrompt: string, userPrompt: string): Promise<string | null> {
  const model = buildModel(cfg);
  try {
    const s = streamSimple(
      model,
      {
        systemPrompt,
        messages: [{ role: "user", content: userPrompt, timestamp: Date.now() }],
      },
      { apiKey: cfg.apiKey },
    );
    const msg = await s.result();
    if (msg.stopReason === "error" || msg.stopReason === "aborted") {
      err("llm", `callRaw stopReason=${msg.stopReason}: ${msg.errorMessage ?? ""}`);
      return null;
    }
    return textOf(msg).trim() || null;
  } catch (e) {
    err("llm", "callRaw 异常", e);
    return null;
  }
}

// 测试连接（6.13）：结果只返回给设置页，绝不进聊天界面
export async function testConnection(cfg: LLMConfig): Promise<{ ok: boolean; message: string }> {
  const model = buildModel(cfg);
  try {
    const s = streamSimple(
      model,
      { messages: [{ role: "user", content: "回复两个字：在的", timestamp: Date.now() }] },
      { apiKey: cfg.apiKey },
    );
    const msg = await s.result();
    if (msg.stopReason === "error" || msg.stopReason === "aborted") {
      return { ok: false, message: `模型返回错误（${msg.errorMessage ?? msg.stopReason}）` };
    }
    return { ok: true, message: `连接成功，模型回了：${textOf(msg).slice(0, 30) || "(空)"}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
