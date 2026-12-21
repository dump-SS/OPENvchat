// Session 存储：sessions/<charId>/<yyyy-mm-dd>.jsonl，追加写。
// pi 的 session 后端在 coding-agent 里（已删），这里自写等价物（阶段0方案第3节）。

import fs from "node:fs";
import path from "node:path";
import type { ChatMessage } from "./types.ts";

function dayFile(sessionDir: string, ts: number): string {
  const d = new Date(ts);
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return path.join(sessionDir, `${name}.jsonl`);
}

export function appendMessage(sessionDir: string, msg: ChatMessage): void {
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.appendFileSync(dayFile(sessionDir, msg.ts), JSON.stringify(msg) + "\n", "utf-8");
}

/**
 * 从会话文件里物理删除一条消息（用户撤回时用）。
 * 只删不存——撤回的原文不能留在磁盘上，否则重启后 loadRecent 会把它读回来，
 * 重新进入她的上下文（技术设计 4.9）。
 * 原子写：先写 .tmp 再 rename，避免中途崩溃留下半个文件。
 */
export function removeMessage(sessionDir: string, id: string, ts: number): boolean {
  const file = dayFile(sessionDir, ts);
  if (!fs.existsSync(file)) return false;
  const lines = fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim());
  const kept = lines.filter((l) => {
    try {
      return (JSON.parse(l) as ChatMessage).id !== id;
    } catch {
      return true; // 坏行原样保留，不顺手删
    }
  });
  if (kept.length === lines.length) return false;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, kept.join("\n") + "\n", "utf-8");
  fs.renameSync(tmp, file);
  return true;
}

// 加载最近 limit 条（跨天文件按时间倒序拼）
export function loadRecent(sessionDir: string, limit = 200): ChatMessage[] {
  if (!fs.existsSync(sessionDir)) return [];
  const files = fs
    .readdirSync(sessionDir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .reverse();
  const out: ChatMessage[] = [];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(sessionDir, f), "utf-8").split("\n").filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        out.push(JSON.parse(lines[i]) as ChatMessage);
      } catch {
        // 跳过坏行
      }
      if (out.length >= limit) return out.reverse();
    }
  }
  return out.reverse();
}

// 会话历史的 LLM 视图：normal 直传；recallHint 是事件（他撤回了消息），也进上下文；图片消息文本占位
export function toLlmHistory(msgs: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
  return msgs
    .filter((m) => m.kind === "normal" || (m.kind === "recallHint" && m.role === "user"))
    .map((m) => ({
      role: m.role,
      content: m.imageId ? (m.text ? `${m.text}（附一张图）` : "（发了一张图）") : m.text,
    }));
}
