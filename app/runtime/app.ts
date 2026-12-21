// 总装配器：每个角色一个运行时实例，共享 Clock/世界/LLM配置/事件总线。
// 所有对 UI 的输出都经过 push()（SSE）。所有错误只进日志（红线②）。

import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  CharacterDef,
  CharacterRuntimeState,
  LLMConfig,
  PushEvent,
  WorldDef,
} from "./types.ts";
import { resolveRoot, charPaths } from "./paths.ts";
import { loadLLMConfig, saveLLMConfig, isConfigured } from "./config.ts";
import { loadCharacters, loadCharacter, loadWorlds, loadState, saveState, buildCharWorld } from "./characters.ts";
import { herNow, TZ_HER } from "./clock.ts";
import { todayPlan, weekendWorkFor } from "./presence.ts";
import { presence, isHighPressure } from "./presence.ts";
import { decide } from "./scheduler.ts";
import { clean } from "./cleaner.ts";
import { chatReply, callRaw } from "./llm.ts";
import { assemblePrompt, moodHintOf } from "./prompt.ts";
import { appendMessage, loadRecent, removeMessage, toLlmHistory } from "./session.ts";
import { extractMemory, appendMemories, getExistingBullets } from "./memory.ts";
import { runCatchup } from "./catchup.ts";
import { maybeGenerateMoment, loadMoments } from "./moments.ts";
import { err, info, initLog } from "./logger.ts";

const TICK_MS = 20_000;
// 用户 30 分钟未回 → 会话暂停 → 记忆提取（验收可用 DREAMCHAT_MEMORY_TIMEOUT_MS 缩短）
const MEMORY_PAUSE_MS = Number(process.env.DREAMCHAT_MEMORY_TIMEOUT_MS) || 30 * 60_000;
// X=6h：同一白天至多早/晚两次提取；测试可用 MEMORY_MIN_INTERVAL_MS 覆盖
const MEMORY_MIN_INTERVAL_MS = Number(process.env.MEMORY_MIN_INTERVAL_MS) || 6 * 3600_000;
// compaction 触发阈值（默认 80 条；验收可用 DREAMCHAT_COMPACTION_THRESHOLD 调低）
const COMPACTION_THRESHOLD = Number(process.env.DREAMCHAT_COMPACTION_THRESHOLD) || 80;

// 图片 mime（按扩展名，图片通道 6.14）
export function mimeOf(imageId: string): string {
  const ext = imageId.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    default:
      return "image/jpeg";
  }
}

class CharRuntime {
  def: CharacterDef;
  state: CharacterRuntimeState;
  messages: ChatMessage[];
  world: WorldDef | undefined;
  pendingUser = false; // 有用户消息待回
  pendingDue: number | null = null;
  typing = false;
  busy = false; // 生成中，防并发
  lastMemoryRun = 0;
  momentDay = ""; // 朋友圈今天掷过没有
  compactionDay = ""; // compaction 今天跑过没有
  windowRolled = ""; // 主动窗口今天掷过的窗口 at（简单去重）

  constructor(def: CharacterDef, state: CharacterRuntimeState, messages: ChatMessage[], world: WorldDef | undefined) {
    this.def = def;
    this.state = state;
    this.messages = messages;
    this.world = world;
  }
}

export class App {
  root: string;
  cfg: LLMConfig;
  mock = process.env.DREAMCHAT_MOCK === "1";
  chars = new Map<string, CharRuntime>();
  worlds: WorldDef[] = [];
  private push: (e: PushEvent) => void;
  private timer: NodeJS.Timeout | null = null;
  private eventQueue: { fromChar: string; toChar: string; text: string; due: number }[] = [];

  constructor(push: (e: PushEvent) => void, root?: string) {
    this.push = push;
    this.root = root ?? resolveRoot();
    initLog(this.root);
    this.cfg = loadLLMConfig(this.root);
  }

  async start(): Promise<void> {
    this.worlds = loadWorlds(this.root);
    for (const def of loadCharacters(this.root)) {
      const st = loadState(this.root, def.id);
      const msgs = loadRecent(charPaths(this.root, def.id).sessionDir);
      const world = this.charWorld(def, this.worlds);
      const rt = new CharRuntime(def, st, msgs, world);
      // 恢复上次运行留下的待回状态
      if (st.pendingUserFlag) rt.pendingUser = true;
      if (st.pendingDueMs) rt.pendingDue = st.pendingDueMs;
      this.chars.set(def.id, rt);
    }
    info("app", `启动：${[...this.chars.keys()].join(", ")}；mock=${this.mock}`);

    // 冷启动/离线补发（6.10）——需要模型；未配置/mock 跳过
    if (isConfigured(this.cfg) && !this.mock) {
      for (const rt of this.chars.values()) {
        try {
          const catchup = await runCatchup({ cfg: this.cfg, char: rt.def, world: rt.world, state: rt.state });
          for (const c of catchup) {
            for (const line of c.text.split("\n")) {
              const msg: ChatMessage = {
                id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                charId: rt.def.id,
                role: "assistant",
                text: line,
                ts: c.ts + Math.random() * 120_000,
                kind: "normal",
                fromCatchup: true,
              };
              rt.messages.push(msg);
              appendMessage(charPaths(this.root, rt.def.id).sessionDir, msg);
              this.push({ type: "message", charId: rt.def.id, message: msg });
            }
          }
          rt.state.lastRunEnd = Date.now();
          saveState(this.root, rt.def.id, rt.state);
        } catch (e) {
          err("catchup", `${rt.def.id} 补发失败`, e);
        }
      }
    } else {
      for (const rt of this.chars.values()) {
        rt.state.lastRunEnd = Date.now();
        saveState(this.root, rt.def.id, rt.state);
      }
    }

    // 主循环
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const rt of this.chars.values()) {
      rt.state.lastRunEnd = Date.now();
      saveState(this.root, rt.def.id, rt.state);
    }
  }

  // ———— 对外操作 ————

  private charWorld(def: CharacterDef, worlds: WorldDef[]): WorldDef | undefined {
    return buildCharWorld(def, worlds);
  }

  private recentOutputs(rt: CharRuntime): string[] {
    return rt.messages
      .filter((m) => m.role === "assistant" && m.kind === "normal")
      .slice(-5)
      .map((m) => m.text);
  }

  private sisterLine(): string | undefined {
    const sis = this.chars.get("诗梦");
    if (!sis) return undefined;
    const plan = todayPlan(herNow(sis.def.timezone || TZ_HER), weekendWorkFor(sis.def.id));
    return `姐姐今天：${plan.todayLine}`;
  }

  getCharMessages(charId: string): ChatMessage[] {
    return this.chars.get(charId)?.messages ?? [];
  }

  getChars(): {
    id: string;
    name: string;
    tier: string;
    lastMessage: { text: string; ts: number; role: string } | null;
    lastAssistantTs: number;
    signature: string;
  }[] {
    return [...this.chars.values()].map((rt) => {
      const last = [...rt.messages].reverse().find((m) => m.kind === "normal");
      const sigMatch = rt.def.files["IDENTITY"]?.match(/Vibe:\*\*\s*([^\n]+)/);
      const sig = sigMatch ? sigMatch[1].split("。")[0].replace(/\*/g, "").trim() : "";
      return {
        id: rt.def.id,
        name: rt.def.name,
        tier: rt.def.tier,
        lastMessage: last
          ? { text: last.imageId ? "[图片]" : last.text, ts: last.ts, role: last.role }
          : null,
        lastAssistantTs: rt.state.lastAssistantMessage,
        signature: sig,
      };
    });
  }

  getConfig(): LLMConfig {
    // key 打码给前端
    return { ...this.cfg, apiKey: this.cfg.apiKey ? "********" : "" };
  }

  setConfig(patch: Partial<LLMConfig>): LLMConfig {
    // 打码的 key 不覆盖真值
    if (patch.apiKey === "********") delete patch.apiKey;
    this.cfg = saveLLMConfig(this.root, patch);
    return this.getConfig();
  }

  async onUserMessage(charId: string, text: string, quoteOf?: string, imageId?: string): Promise<void> {
    const rt = this.chars.get(charId);
    if (!rt) return;
    const msg: ChatMessage = {
      id: `m-${Date.now().toString(36)}`,
      charId,
      role: "user",
      text,
      ts: Date.now(),
      kind: "normal",
      quoteOf,
      imageId,
    };
    rt.messages.push(msg);
    appendMessage(charPaths(this.root, charId).sessionDir, msg);
    this.push({ type: "message", charId, message: msg });
    rt.state.lastUserMessage = Date.now();
    rt.state.lastInteraction = Date.now();
    rt.pendingUser = true;
    rt.state.pendingUserFlag = true;
    saveState(this.root, charId, rt.state);

    // 调度决策（6.1：先决策，再显示"正在输入"，再调模型）
    const now = herNow(rt.def.timezone);
    const decision = decide({
      now,
      presence: presence(now, weekendWorkFor(rt.def.id)),
      tier: rt.def.tier,
      state: rt.state,
      hasPendingUser: rt.pendingUser,
      pendingDue: rt.pendingDue,
      recentProactive: this.unreadOf(rt),
    });
    info("sched", `${charId} 用户消息 → ${decision.action} (${decision.reason})`);
    if (decision.action === "speak" && decision.kind === "reply") {
      rt.pendingUser = false;
      await this.generateReply(rt, quoteOf ? this.quotedText(rt, quoteOf) : undefined, undefined, imageId);
    } else if (decision.action === "delayed") {
      rt.pendingUser = false;
      rt.pendingDue = decision.dueMs;
      rt.state.pendingUserFlag = false;
      rt.state.pendingDueMs = decision.dueMs;
      saveState(this.root, charId, rt.state);
      this.writePending(rt);
    }
    // silence：什么都不做（这是行为，不是错误）
  }

  // 用户撤回（6.6）：撤回事件进她上下文，她有几率问"撤什么了"
  // 技术设计 4.9：原文只有用户能看——不进 prompt、不进状态、不留在会话文件里。
  async onUserRecall(charId: string, messageId: string): Promise<boolean> {
    const rt = this.chars.get(charId);
    if (!rt) return false;
    const idx = rt.messages.findIndex((m) => m.id === messageId && m.role === "user");
    if (idx < 0) return false;
    const removed = rt.messages[idx];
    const originalLength = removed.text.length;
    rt.messages.splice(idx, 1);
    // 磁盘上也要删干净，否则重启后 loadRecent 会把原文读回她的上下文
    removeMessage(charPaths(this.root, charId).sessionDir, messageId, removed.ts);
    this.push({ type: "recall", charId, messageId });
    // 写一个撤回占位进 session（她的上下文里有这个事件，但不含内容）
    const hint: ChatMessage = {
      id: `m-${Date.now().toString(36)}`,
      charId,
      role: "user",
      text: "（他撤回了一条消息）",
      ts: Date.now(),
      kind: "recallHint",
    };
    rt.messages.push(hint);
    appendMessage(charPaths(this.root, charId).sessionDir, hint);
    rt.state.recalledByUser.push({ ts: Date.now(), messageId, length: originalLength });
    saveState(this.root, charId, rt.state);
    // 30% 她问一句（受状态影响：忙就不问）。她不知道内容，所以"撤什么了"是真问。
    const now = herNow(rt.def.timezone);
    const p = presence(now, weekendWorkFor(rt.def.id));
    if (p === "free" && Math.random() < 0.3 && isConfigured(this.cfg)) {
      await this.generateReply(
        rt,
        undefined,
        "他刚撤回了一条消息。你没看见内容。可以问一句「撤什么了」，也可以当没发生。当没发生就输出：（不说话）",
      );
    }
    return true;
  }

  // ———— 生成 ————

  private async generateReply(rt: CharRuntime, quotedText?: string, extraHint?: string, userImageId?: string): Promise<void> {
    if (rt.busy) return;
    rt.busy = true;
    this.setTyping(rt, true);
    try {
      let raw: string | null;
      if (this.mock) {
        await new Promise((r) => setTimeout(r, 1200));
        const scripted = process.env.DREAMCHAT_MOCK_LINES;
        raw = scripted ?? ["嗯。", "……知道了。", "还有事？"].slice(0, 1 + Math.floor(Math.random() * 2)).join("\n");
      } else {
        if (!isConfigured(this.cfg)) {
          info("llm", "未配置：她没回");
          return; // 红线①：不崩溃、不提示，就是没回
        }
        const now = herNow(rt.def.timezone);
        const nightWindow = now.hour >= 23 || now.hour === 0;
        const system = assemblePrompt({
          char: rt.def,
          world: rt.world,
          recentSaid: this.recentOutputs(rt),
          sisterLine: rt.def.id === "诗梦" ? undefined : this.sisterLine(),
          now,
          presence: presence(now, weekendWorkFor(rt.def.id)),
          state: rt.state,
          nightWindow,
          unread: this.unreadOf(rt),
          summary: this.summaryOf(rt),
          maxLines: nightWindow ? 5 : 3,
          quotedText,
          moodHint: moodHintOf(rt.state.moodDelta),
          recalledHint: extraHint?.includes("撤回") ? extraHint : undefined,
          allowSendImage: this.cfg.multimodal,
        });
        const lastUser = rt.messages.filter((m) => m.role === "user" && m.kind === "normal").slice(-1)[0];
        const userText = extraHint && extraHint.startsWith("他刚撤回")
          ? "（他撤回了一条消息）"
          : lastUser?.text || "……";
        // 用户随消息发的图（GOAL 6.14）；追问时重发最近一张图，否则模型看不见历史图
        let userImage: { data: string; mimeType: string } | undefined;
        if (this.cfg.multimodal) {
          const imgId = userImageId ?? this.recentImageOf(rt);
          if (imgId) {
            try {
              const buf = fs.readFileSync(this.imagePath(rt.def.id, imgId));
              userImage = { data: buf.toString("base64"), mimeType: mimeOf(imgId) };
              info("image", `本次带视觉输入：${imgId} ${(buf.length / 1024).toFixed(0)}KB`);
            } catch (e) {
              err("image", "读用户图失败", e);
            }
          }
        }
        raw = await chatReply({
          cfg: this.cfg,
          systemPrompt: system,
          history: toLlmHistory(rt.messages.slice(-40)),
          userText,
          userImage,
        });
      }
      if (!raw) return; // 模型挂了 = 她没回
      const night = herNow(rt.def.timezone).hour >= 23;
      const { lines, recalls, images } = clean(raw, night ? 5 : 3);
      // 她撤回（6.6）：recall 行不进 UI，显示"撤回了一条消息"占位；原文只进日志+她的记忆
      for (const r of recalls) {
        err("recall", `${rt.def.name} 撤回了：「${r}」`); // 撤回内容永远不出现在界面（红线）
        const hint: ChatMessage = {
          id: `m-${Date.now().toString(36)}-r`,
          charId: rt.def.id,
          role: "assistant",
          text: `${rt.def.name}撤回了一条消息`,
          ts: Date.now(),
          kind: "recallHint",
        };
        rt.messages.push(hint);
        appendMessage(charPaths(this.root, rt.def.id).sessionDir, hint);
        this.push({ type: "message", charId: rt.def.id, message: hint });
        // 撤回内容写进她的记忆（她记得自己说过什么）
        appendMemories(rt.def.dir, [`我撤回过一句话（没发出去到底）：「${r.slice(0, 40)}」`], []);
        rt.def = { ...rt.def, files: { ...rt.def.files, MEMORY: fs.readFileSync(path.join(rt.def.dir, "MEMORY.md"), "utf-8") } };
      }
      if (lines.length === 0 && images.length === 0) return; // 污染/全撤回 = 没回
      await this.deliverLines(rt, lines, false);
      // 她回发图（6.14）：[[IMG:x]] 标记 → 图消息（只能回发已有图，无生图端点）
      for (const img of images.slice(0, 1)) {
        if (!fs.existsSync(this.imagePath(rt.def.id, img))) {
          err("image", `她试图发不存在的图：${img}`);
          continue;
        }
        await this.deliverImage(rt, img);
      }
    } catch (e) {
      err("reply", `${rt.def.id} 生成失败`, e);
    } finally {
      this.setTyping(rt, false);
      rt.busy = false;
      rt.state.lastAssistantMessage = Date.now();
      rt.state.lastInteraction = Date.now();
      saveState(this.root, rt.def.id, rt.state);
    }
  }

  // 分条发送延迟模型（6.5）：delay = 800 + 字数×150 + rand(0,1500)；10% 追加 2–5 秒停顿
  private async deliverLines(rt: CharRuntime, lines: string[], proactive: boolean): Promise<void> {
    for (const line of lines) {
      const delay = 800 + line.length * 150 + Math.random() * 1500 + (Math.random() < 0.1 ? 2000 + Math.random() * 3000 : 0);
      await new Promise((r) => setTimeout(r, Math.min(delay, 8000)));
      const msg: ChatMessage = {
        id: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        charId: rt.def.id,
        role: "assistant",
        text: line,
        ts: Date.now(),
        kind: "normal",
      };
      rt.messages.push(msg);
      appendMessage(charPaths(this.root, rt.def.id).sessionDir, msg);
      this.push({ type: "message", charId: rt.def.id, message: msg }); // 主动消息不显示"正在输入"（6.5）
    }
    this.appendUnread(rt, lines); // 未读.md 与真实输出对齐（去重源）
  }

  // 她发一条图消息（回发已有图）
  private async deliverImage(rt: CharRuntime, imageId: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 1200 + Math.random() * 1500));
    const msg: ChatMessage = {
      id: `m-${Date.now().toString(36)}-i`,
      charId: rt.def.id,
      role: "assistant",
      text: "",
      ts: Date.now(),
      kind: "normal",
      imageId,
    };
    rt.messages.push(msg);
    appendMessage(charPaths(this.root, rt.def.id).sessionDir, msg);
    this.push({ type: "message", charId: rt.def.id, message: msg });
  }

  imagePath(charId: string, imageId: string): string {
    // 只允许文件名本身，防路径穿越
    const safe = path.basename(imageId);
    return path.join(charPaths(this.root, charId).sessionDir, "images", safe);
  }

  // 最近一张用户发的图（20 条以内）：追问时重发给模型看
  private recentImageOf(rt: CharRuntime): string | undefined {
    const withImg = rt.messages
      .slice(-20)
      .filter((m) => m.role === "user" && m.kind === "normal" && m.imageId);
    return withImg[withImg.length - 1]?.imageId;
  }

  private setTyping(rt: CharRuntime, on: boolean): void {
    if (rt.typing === on) return;
    rt.typing = on;
    this.push({ type: "typing", charId: rt.def.id, on });
  }

  // ———— 主循环 ————

  private async tick(): Promise<void> {
    for (const rt of this.chars.values()) {
      try {
        await this.tickChar(rt);
      } catch (e) {
        err("tick", `${rt.def.id}`, e);
      }
    }
    // 事件总线（阶段4 最小实现）：到期的事件投递
    this.drainEventQueue();
  }

  private async tickChar(rt: CharRuntime): Promise<void> {
    const now = herNow(rt.def.timezone);
    const p = presence(now, weekendWorkFor(rt.def.id));

    // 1) 补回队列到期
    if (rt.pendingDue && rt.pendingDue <= now.ms && p === "free" && !rt.busy) {
      rt.pendingDue = null;
      rt.state.pendingDueMs = undefined;
      saveState(this.root, rt.def.id, rt.state);
      this.clearPending(rt);
      info("sched", `${rt.def.id} 补回时机到`);
      await this.generateReply(rt, undefined, "（系统：现在有空了，回他刚才那条消息。可以自然带一点「刚才在忙」的痕迹，但不是汇报。）");
      return;
    }

    // 2) 用户消息积压但状态已转 free（上课→放学）
    if (rt.pendingUser && p === "free" && !rt.busy) {
      rt.pendingUser = false;
      rt.state.pendingUserFlag = false;
      saveState(this.root, rt.def.id, rt.state);
      await this.generateReply(rt, undefined, "（系统：刚忙完，现在回他的消息。）");
      return;
    }

    // 3) 记忆提取（6.4）：三条件同时满足才触发，全部可持久化——重启绝不单独触发
    // ① 会话暂停：用户 30 分钟未回（N=30min，即 GOAL 6.4 的暂停定义）
    // ② 实质内容：自上次提取水位后有用户消息且总量 ≥30 字（纯寒暄由提取模型输出空数组兜底）
    // ③ 距上次提取 ≥6h（X=6h：同一白天至多早/晚两次，配合去重与水位，重启 0 增长）
    const memorySince = rt.state.memoryUpToTs || 0;
    const seg = rt.messages.filter((m) => m.ts > memorySince && m.kind === "normal");
    const segUser = seg.filter((m) => m.role === "user").length;
    const segChars = seg.reduce((n, m) => n + m.text.length, 0);
    const paused = rt.state.lastUserMessage > 0 && Date.now() - rt.state.lastUserMessage > MEMORY_PAUSE_MS;
    const cooled = !rt.state.lastMemoryRun || Date.now() - rt.state.lastMemoryRun > MEMORY_MIN_INTERVAL_MS;
    if (
      paused &&
      cooled &&
      seg.length > 0 &&
      segUser >= 1 &&
      segChars >= 30 &&
      !this.mock &&
      isConfigured(this.cfg)
    ) {
      // 水位先推进再提取：进程崩溃最多丢一次提取，不会重复写
      rt.state.lastMemoryRun = Date.now();
      rt.state.memoryUpToTs = rt.messages[rt.messages.length - 1]?.ts ?? Date.now();
      saveState(this.root, rt.def.id, rt.state);
      info(
        "memory",
        `触发提取：暂停 ${Math.round((Date.now() - rt.state.lastUserMessage) / 60000)} 分；新段 ${seg.length} 条 / ${segChars} 字（用户 ${segUser}）；距上次 ${rt.state.lastMemoryRun ? Math.round((Date.now() - rt.state.lastMemoryRun) / 3600000) + "h" : "从未"}`
      );
      try {
        const result = await extractMemory(this.cfg, seg, getExistingBullets(rt.def.dir));
        const stats = appendMemories(rt.def.dir, result.memories, result.pendingTopics);
        info(
          "memory",
          `写入 ${stats.memAdded} 条（去重弃 ${stats.memDupDropped}），待续 +${stats.topicAdded}（去重弃 ${stats.topicDupDropped}），防膨胀淘汰 ${stats.evicted}`
        );
        rt.def = { ...rt.def, files: { ...rt.def.files, MEMORY: fs.readFileSync(path.join(rt.def.dir, "MEMORY.md"), "utf-8") } };
        // 情绪后效（6.9）
        rt.state.moodDelta = Math.max(-2, Math.min(2, rt.state.moodDelta + result.moodDelta));
        saveState(this.root, rt.def.id, rt.state);
      } catch (e) {
        err("memory", `${rt.def.id} 提取失败`, e);
      }
    }

    // 3.5) compaction（6.11 定制规则）：每天最多一次，消息超 80 条时把前半压成摘要
    if (
      rt.compactionDay !== now.dateStr &&
      rt.messages.length > COMPACTION_THRESHOLD &&
      !this.mock &&
      isConfigured(this.cfg)
    ) {
      rt.compactionDay = now.dateStr;
      try {
        const cut = Math.floor(rt.messages.length / 2);
        const older = rt.messages.slice(0, cut);
        const transcript = older
          .filter((mm) => mm.kind === "normal")
          .map((mm) => `${mm.role === "user" ? "他" : rt.def.name}：${mm.text}`)
          .join("\n");
        const COMPACT_SYSTEM =
          "你是对话压缩器。把这段聊天记录压成摘要，规则：保留关系进展、承诺、情绪节点、说定的计划、待续的话题；丢弃日常闲聊。输出 300 字以内的摘要，第三人称，条目式。只输出摘要。";
        const sum = await callRaw(this.cfg, COMPACT_SYSTEM, transcript.slice(-8000));
        if (sum) {
          fs.writeFileSync(charPaths(this.root, rt.def.id).summary, `（更早对话的摘要，${now.dateStr}）\n${sum}\n`, "utf-8");
          info("compact", `${rt.def.id}: 压缩 ${older.length} 条 → 摘要 ${sum.length} 字`);
        }
      } catch (e) {
        err("compact", `${rt.def.id} 压缩失败`, e);
      }
    }

    // 4) 情绪日衰减 + 高压日标记
    const today = now.dateStr;
    if (rt.state.lastProactiveDay !== today || rt.state.proactiveCountToday > 0 && !rt.state.rolledWindows?.some((w) => w.startsWith(today))) {
      // 新的一天：衰减、清计数、清窗口记录
      if (rt.state.moodDelta !== 0) {
        rt.state.moodDelta += rt.state.moodDelta > 0 ? -1 : 1;
      }
      if (!rt.state.rolledWindows?.some((w) => w.startsWith(today))) {
        rt.state.proactiveCountToday = 0;
        rt.state.rolledWindows = [];
      }
      rt.state.highPressure = isHighPressure(today);
      saveState(this.root, rt.def.id, rt.state);
    }

    // 5) 主动窗口（6.1）+ 朋友圈（6.8）+ 待回
    if (!rt.busy && !rt.typing && !this.mock && isConfigured(this.cfg)) {
      const decision = decide({
        now,
        presence: p,
        tier: rt.def.tier,
        state: rt.state,
        hasPendingUser: rt.pendingUser,
        pendingDue: rt.pendingDue,
        recentProactive: this.unreadOf(rt),
      });
      if (decision.action === "speak" && decision.kind !== "reply") {
        info("sched", `${rt.def.id} 主动：${decision.reason}`);
        rt.state.proactiveCountToday += 1;
        rt.state.lastProactiveDay = today;
        saveState(this.root, rt.def.id, rt.state);
        await this.generateProactive(rt, decision.kind === "topicFollowup");
        return;
      }
    }

    // 朋友圈：每天掷一次（她的日）。验收可用 DREAMCHAT_MOMENTS_CHANCE 提高
    if (rt.momentDay !== today && !this.mock && isConfigured(this.cfg)) {
      rt.momentDay = today;
      const post = await maybeGenerateMoment({
        cfg: this.cfg,
        root: this.root,
        char: rt.def,
        world: rt.world,
        state: rt.state,
        chance: Number(process.env.DREAMCHAT_MOMENTS_CHANCE) || 0.2,
      });
      if (post) this.push({ type: "moments", post });
    }
  }

  private async generateProactive(rt: CharRuntime, topicFollowup: boolean): Promise<void> {
    rt.busy = true;
    try {
      const now = herNow(rt.def.timezone);
      const system = assemblePrompt({
        char: rt.def,
        world: rt.world,
        recentSaid: this.recentOutputs(rt),
        sisterLine: rt.def.id === "诗梦" ? undefined : this.sisterLine(),
        now,
        presence: presence(now, weekendWorkFor(rt.def.id)),
        state: rt.state,
        nightWindow: now.hour >= 23,
        unread: this.unreadOf(rt),
        summary: this.summaryOf(rt),
        maxLines: 3,
        moodHint: moodHintOf(rt.state.moodDelta),
      });
      const user = topicFollowup
        ? "（系统注入）距你们上次说话有一阵了。看看 MEMORY 里有没有没下文的事（他说过要考试/要出门之类的），挑一件自然地问一句。没有就说一件你自己今天的事。1-3条。"
        : "（系统注入）你现在想给他发条微信。一件具体的小事，或一句话。别问在吗。1-3条。";
      const raw = await callRaw(this.cfg, system, user);
      if (!raw) return;
      const { lines } = clean(raw, 3);
      if (!lines.length) return;
      await this.deliverLines(rt, lines, true);
      // 事件总线联动（阶段4）：她提到别的角色 → 那个角色有几率来找用户
      this.maybeCrossCharacter(rt, lines.join(" "));
    } finally {
      rt.busy = false;
    }
  }

  private maybeCrossCharacter(from: CharRuntime, text: string): void {
    for (const other of this.chars.values()) {
      if (other.def.id === from.def.id) continue;
      // 短名（目录名）或全名命中都算提到
      if ((text.includes(other.def.id) || text.includes(other.def.name)) && Math.random() < 0.3) {
        this.eventQueue.push({
          fromChar: from.def.id,
          toChar: other.def.id,
          text: `${from.def.name}刚才在微信里提到了你（${other.def.name}）`,
          due: Date.now() + (30 + Math.random() * 90) * 60_000, // 半小时到两小时后
        });
        info("bus", `事件入队：${from.def.name} → ${other.def.name}`);
      }
    }
  }

  private drainEventQueue(): void {
    const due = this.eventQueue.filter((e) => e.due <= Date.now());
    this.eventQueue = this.eventQueue.filter((e) => e.due > Date.now());
    for (const e of due) {
      const rt = this.chars.get(e.toChar);
      if (!rt || rt.busy || !isConfigured(this.cfg) || this.mock) continue;
      info("bus", `事件触发：${e.text}`);
      void this.generateProactive(rt, false);
    }
  }

  // ———— 工作文件（未读.md / 待回.md，新建文件） ————

  private unreadOf(rt: CharRuntime): string[] {
    const p = charPaths(this.root, rt.def.id).unread;
    try {
      return fs.readFileSync(p, "utf-8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  }

  private appendUnread(rt: CharRuntime, lines: string[]): void {
    const p = charPaths(this.root, rt.def.id).unread;
    const prev = this.unreadOf(rt);
    const next = [...prev, ...lines].slice(-5);
    fs.writeFileSync(p, next.join("\n") + "\n", "utf-8");
  }

  private writePending(rt: CharRuntime): void {
    const p = charPaths(this.root, rt.def.id).pendingReply;
    fs.writeFileSync(p, JSON.stringify({ due: rt.pendingDue }) + "\n", "utf-8");
  }

  private clearPending(rt: CharRuntime): void {
    const p = charPaths(this.root, rt.def.id).pendingReply;
    try {
      fs.writeFileSync(p, "", "utf-8");
    } catch {
      // ignore
    }
  }

  private summaryOf(rt: CharRuntime): string | undefined {
    try {
      const s = fs.readFileSync(charPaths(this.root, rt.def.id).summary, "utf-8").trim();
      return s || undefined;
    } catch {
      return undefined;
    }
  }

  private quotedText(rt: CharRuntime, id: string): string | undefined {
    const m = rt.messages.find((x) => x.id === id);
    return m?.text;
  }

  // 朋友圈数据给前端
  getMoments() {
    return loadMoments(this.root);
  }
}
