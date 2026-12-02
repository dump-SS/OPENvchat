// 记忆自动提取（GOAL 6.4）+ 情绪后效（6.9）。
// 触发：用户 30 分钟未回 → 会话暂停 → 轻量调用提取 → 追加 MEMORY.md（只追加，上限5条）。

import fs from "node:fs";
import path from "node:path";
import { callRaw } from "./llm.ts";
import type { LLMConfig, ChatMessage } from "./types.ts";
import { err, info } from "./logger.ts";

const EXTRACT_SYSTEM = `你是记忆提取器。输入是一段对话（他是用户，"她"是角色）。提取值得记住的事：
- 关系进展、承诺、情绪节点、用户透露的新信息、说定的计划、未完成的悬念/待续话题
- 不记日常闲聊、重复内容
输出 JSON，字段：
{"memories": ["..."], "mood_delta": 0, "pending_topics": ["..."]}
memories 最多 5 条，每条一句话，用"她"的视角口吻（例：他下周要考试）。没有可记的就空数组。
mood_delta 是这次会话对她的情绪影响，-2 到 +2 的整数。
pending_topics 是待续话题（例：他下周考试→之后可以问考得怎么样），没有就空数组。
只输出 JSON，别的什么都不要。`;

export interface ExtractResult {
  memories: string[];
  moodDelta: number;
  pendingTopics: string[];
}

export function parseExtract(raw: string | null): ExtractResult {
  if (!raw) return { memories: [], moodDelta: 0, pendingTopics: [] };
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return { memories: [], moodDelta: 0, pendingTopics: [] };
  try {
    const obj = JSON.parse(m[0]);
    return {
      memories: (Array.isArray(obj.memories) ? obj.memories : []).slice(0, 5).map(String),
      moodDelta: Math.max(-2, Math.min(2, Number(obj.mood_delta) || 0)),
      pendingTopics: (Array.isArray(obj.pending_topics) ? obj.pending_topics : []).slice(0, 3).map(String),
    };
  } catch {
    return { memories: [], moodDelta: 0, pendingTopics: [] };
  }
}

export async function extractMemory(
  cfg: LLMConfig,
  messages: ChatMessage[],
  existing: string[] = [],
): Promise<ExtractResult> {
  const transcript = messages
    .slice(-40)
    .map((m) => `${m.role === "user" ? "他" : "她"}：${m.text}`)
    .join("\n");
  if (!transcript.trim()) return { memories: [], moodDelta: 0, pendingTopics: [] };
  // 已有记忆喂给提取模型：换措辞的复述在生成侧就被拦下（写入侧仍有确定性闸门兜底）
  const existingBlock = existing.length
    ? `\n\n以下是已有记忆条目，语义重复的不要输出：${existing.map((e) => `\n- ${e}`).join("")}`
    : "";
  const raw = await callRaw(cfg, EXTRACT_SYSTEM + existingBlock, transcript);
  const result = parseExtract(raw);
  if (result.memories.length > 0) info("memory", `提取 ${result.memories.length} 条`);
  return result;
}

// —— MEMORY.md 条目管理：去重 + 防膨胀 + 统计 ——

// 归一化：去人称/标点/空白/大小写。人称剥离让 "我今天去神社" 与 "她今天去神社" 判等。
function normEntry(s: string): string {
  return s
    .replace(/[我他她你它它们她们咱]/g, "")
    .replace(/[，。、！？!?.~〜～…·「」『』（）():：；;“”‘’\s-]+/g, "")
    .toLowerCase();
}

// 重复判定（写入侧，确定性）：归一化后互相包含，或二字组 Jaccard ≥ 0.6。
// 选写入侧而非提取模型自判的理由：确定性、零额外 token、可单测；
// 模型自判需要把整份 MEMORY 塞进提取 prompt（成本高且仍会漏）。
function isDup(a: string, b: string): boolean {
  const x = normEntry(a);
  const y = normEntry(b);
  if (x.length < 4 || y.length < 4) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const g = (t: string): Set<string> => {
    const set = new Set<string>();
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const gx = g(x);
  const gy = g(y);
  if (gx.size === 0 || gy.size === 0) return false;
  let inter = 0;
  for (const v of gx) if (gy.has(v)) inter++;
  return inter / (gx.size + gy.size - inter) >= 0.6;
}

interface MemSection {
  header: string;
  lines: string[];
}

// 解析 MEMORY.md：首段散文 + 若干 "## …" 小节（小节内原样保留行）
function parseMemorySections(md: string): { head: string; sections: MemSection[] } {
  const sections: MemSection[] = [];
  const head: string[] = [];
  let cur: MemSection | null = null;
  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) {
      cur = { header: line, lines: [] };
      sections.push(cur);
      continue;
    }
    if (cur) cur.lines.push(line);
    else head.push(line);
  }
  return { head: head.join("\n").trimEnd(), sections };
}

const bulletsOf = (s: MemSection): string[] => s.lines.filter((l) => l.startsWith("- "));

// 防膨胀：某类小节条目数超上限时，从最旧的小节、最旧的条目开始淘汰（防膨胀，非遗忘特性）
function capKind(sections: MemSection[], kind: string, cap: number): number {
  let evicted = 0;
  const count = () =>
    sections.filter((s) => s.header.includes(kind)).reduce((n, s) => n + s.lines.filter((l) => l.startsWith("- ")).length, 0);
  for (const s of sections) {
    if (count() <= cap) break;
    if (!s.header.includes(kind)) continue;
    while (count() > cap) {
      const i = s.lines.findIndex((l) => l.startsWith("- "));
      if (i < 0) break;
      s.lines.splice(i, 1);
      evicted++;
    }
    if (s.lines.every((l) => !l.trim())) {
      const idx = sections.indexOf(s);
      sections.splice(idx, 1);
    }
  }
  return evicted;
}

export function getExistingBullets(charDir: string): string[] {
  const file = path.join(charDir, "MEMORY.md");
  const md = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  const parsed = parseMemorySections(md);
  return parsed.sections
    .flatMap((s) => s.lines)
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim())
    .slice(-20);
}

export interface MemoryWriteStats {
  memAdded: number;
  memDupDropped: number;
  topicAdded: number;
  topicDupDropped: number;
  evicted: number;
}

// 追加提取结果：逐条与既有条目去重（人称/标点归一 + 包含 + 二字组 Jaccard），
// 记下的上限 60 条、待续话题上限 20 条，超限从最旧淘汰。
export function appendMemories(charDir: string, memories: string[], pendingTopics: string[]): MemoryWriteStats {
  const file = path.join(charDir, "MEMORY.md");
  const md = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  const { head, sections } = parseMemorySections(md);
  const existing = sections.flatMap(bulletsOf);

  const accepted: string[] = [];
  let memDupDropped = 0;
  for (const m of memories) {
    if (existing.some((e) => isDup(e, m)) || accepted.some((x) => isDup(x, m))) {
      memDupDropped++;
      continue;
    }
    accepted.push(m);
    existing.push(m);
  }

  const topicExisting = sections
    .filter((s) => s.header.includes("待续话题"))
    .flatMap(bulletsOf);
  const topics: string[] = [];
  let topicDupDropped = 0;
  for (const t of pendingTopics) {
    if (topicExisting.some((e) => isDup(e, t)) || topics.some((x) => isDup(x, t))) {
      topicDupDropped++;
      continue;
    }
    topics.push(t);
    topicExisting.push(t);
  }

  const stamp = new Date().toISOString().slice(0, 10);
  if (accepted.length) {
    sections.push({ header: `## ${stamp} 记下的（自动提取）`, lines: accepted.map((m) => `- ${m}`) });
  }
  if (topics.length) {
    sections.push({ header: `## ${stamp} 待续话题`, lines: topics.map((t) => `- ${t}`) });
  }

  const evicted = capKind(sections, "自动提取", 60) + capKind(sections, "待续话题", 20);

  const body = [head, ...sections.map((s) => [s.header, ...s.lines].join("\n"))]
    .filter((part) => part.trim())
    .join("\n\n");
  fs.writeFileSync(file, body + "\n", "utf-8");
  return { memAdded: accepted.length, memDupDropped, topicAdded: topics.length, topicDupDropped, evicted };
}
