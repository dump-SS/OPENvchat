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
