// Presence：在场状态机（GOAL 6.2 阶段2）。
// 依据：日程.md 的每周固定节奏 + 学期事件表。作息编码在代码里（数据文件是给她看的散文，不解析），
// 与日程.md 对齐；高压周（考试周/文化祭）从学期表推。偏差记简报。

import fs from "node:fs";
import path from "node:path";
import { resolveRoot } from "./paths.ts";
import type { HerNow } from "./clock.ts";
import type { PresenceState } from "./types.ts";

// 学期高压/特殊时段（来自 日程.md 事件表，2026 秋学期）
const SPECIAL_WEEKS: { start: string; end: string; kind: "prep" | "festival" | "exam" | "break" }[] = [
  { start: "2026-11-02", end: "2026-11-06", kind: "prep" }, // 文化祭准备，教室待到 18:00
  { start: "2026-11-07", end: "2026-11-08", kind: "festival" }, // 文化祭，全天
  { start: "2026-11-16", end: "2026-11-20", kind: "exam" }, // 期中考试
  { start: "2026-12-07", end: "2026-12-11", kind: "exam" }, // 期末考
  { start: "2026-12-24", end: "2027-01-06", kind: "break" }, // 冬假
];

export function specialKind(dateStr: string): "prep" | "festival" | "exam" | "break" | null {
  for (const w of SPECIAL_WEEKS) {
    if (dateStr >= w.start && dateStr <= w.end) return w.kind;
  }
  return null;
}

export function isHighPressure(dateStr: string): boolean {
  const k = specialKind(dateStr);
  return k === "exam" || k === "prep" || k === "festival";
}

// 每角色周末打工开关（唯一处）：诗梦周末在日生下神社打工
export function weekendWorkFor(id: string): boolean {
  return id === '诗梦';
}

// 状态：sleeping / class / work / free
export function presence(now: HerNow, weekendWork = true): PresenceState {
  // 验收/调试用：config/presence.override 文件内容为 free/class/work/sleeping 时强制生效
  try {
    const p = path.join(resolveRoot(), "config", "presence.override");
    const v = fs.readFileSync(p, "utf-8").trim() as PresenceState;
    if (v === "free" || v === "sleeping" || v === "class" || v === "work") return v;
  } catch {
    // 无覆盖文件 → 正常作息
  }
  const m = now.minutes;
  const satSun = now.weekday === 0 || now.weekday === 6;
  const special = specialKind(now.dateStr);
  void 0;

  // 睡着：00:30–06:40
  if (m >= 0 && m < 6 * 60 + 40) return "sleeping";
  if (m >= 24 * 60 - 30) return "sleeping"; // 23:30 后也按睡着窗口处理（深夜窗口见 scheduler）
  if (m < 6 * 60 + 40) return "sleeping";

  if (special === "break") {
    // 冬假：没有课，周末打工照旧
    if (satSun && m >= 9 * 60 && m < 17 * 60) return "work";
    return m >= 23 * 60 ? "sleeping" : "free";
  }

  if (special === "festival") {
    // 文化祭全天在会场（站门口收票）
    return m >= 9 * 60 && m < 18 * 60 ? "work" : "free";
  }

  if (satSun) {
    // 周六日打工：日生下神社（仅诗梦；weekendWork=false 的角色周末空闲）
    return weekendWork && m >= 9 * 60 && m < 17 * 60 ? "work" : "free";
  }

  // 平日（含 prep/exam 周：放学更晚）
  const schoolEnd = special === "prep" ? 18 * 60 : special === "exam" ? 16 * 60 : 15 * 60 + 20;
  const schoolStart = 8 * 60 + 10;
  if (m >= schoolStart && m < schoolEnd) return "class";
  // 放学后到打工（打工日周中不会有，简化）
  return "free";
}

export function presenceLabel(s: PresenceState): string {
  switch (s) {
    case "sleeping":
      return "睡着";
    case "class":
      return "上课中";
    case "work":
      return "打工中";
    default:
      return "有空";
  }
}

export interface DayPlan {
  nowLine: string;
  todayLine: string;
}

// 今天日程的明确结论（含否定结论：没打工/没课），不许模型自己从素材推
export function todayPlan(now: HerNow, weekendWork: boolean): DayPlan {
  const m = now.minutes;
  const wd = now.weekday;
  const weekend = wd === 0 || wd === 6;
  const special = specialKind(now.dateStr);
  const inOpen = (a: number, b: number) => m >= a && m < b;
  let today: string;
  let nowLine: string;
  if (special === 'break') {
    today = weekend && weekendWork ? '今天在日生下神社打工。' : '今天是假期，没课也没打工。';
    nowLine = weekend && weekendWork && inOpen(9 * 60, 17 * 60) ? '在神社打工。' : '在寮。';
  } else if (special === 'festival') {
    today = '今天是文化祭，我在会场收票。';
    nowLine = inOpen(9 * 60, 18 * 60) ? '在文化祭会场收票。' : '祭典收摊了，在寮。';
  } else if (special === 'prep') {
    today = '文化祭准备周，放学后留在教室弄布置，弄到六点。';
    nowLine = m < 8 * 60 + 10 ? '在寮，还没出门。' : inOpen(8 * 60 + 10, 18 * 60) ? '在学校弄文化祭的布置。' : '布置完了，在寮。';
  } else if (special === 'exam') {
    today = '考试周，今天有考试。';
    nowLine = m < 8 * 60 + 10 ? '在寮，还没出门。' : inOpen(8 * 60 + 10, 16 * 60) ? '在学校考试。' : '考完了，在寮看书。';
  } else if (weekend) {
    if (weekendWork) {
      today = '今天在日生下神社打工。';
      nowLine = inOpen(9 * 60, 17 * 60) ? '在神社打工，站柜台卖御守。' : '打工结束，在寮。';
    } else {
      today = '今天周末，没课也没打工。';
      nowLine = '在寮。';
    }
  } else {
    const wed = wd === 3;
    today = (wed ? '今天上课，下午三点就放了。' : '今天在学校上课，没打工。') + (wd === 1 ? '轮到我值日。' : '');
    const end = wed ? 15 * 60 : 15 * 60 + 20;
    nowLine = m < 8 * 60 + 10 ? '在寮，还没出门。' : inOpen(8 * 60 + 10, end) ? '在学校上课。' : '放学了，在寮。';
  }
  return { nowLine, todayLine: today };
}
