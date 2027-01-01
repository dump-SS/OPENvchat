// Presence：在场状态机（GOAL 6.2 阶段2）。
// 依据：日程.md 的每周固定节奏 + 学期事件表。作息编码在代码里（数据文件是给她看的散文，不解析），
// 与日程.md 对齐；学期特殊周从 worlds/<world>/world.yaml 读取（T-002），代码不再硬编码学期表。

import fs from "node:fs";
import path from "node:path";
import { resolveRoot } from "./paths.ts";
import type { HerNow } from "./clock.ts";
import type { PresenceState } from "./types.ts";

export type SpecialWeekKind = "prep" | "festival" | "exam" | "break";

export interface SpecialWeek {
  start: string; // yyyy-mm-dd
  end: string; // yyyy-mm-dd
  kind: SpecialWeekKind;
}

const SPECIAL_KINDS = new Set<string>(["prep", "festival", "exam", "break"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// 按 world.yaml 绝对路径缓存解析结果（null 也缓存：缺失/写坏不抛异常、不反复读盘）
const weekCache = new Map<string, SpecialWeek[] | null>();

function firstWorldYaml(root: string): string | null {
  const dir = path.join(root, "worlds");
  try {
    const names = fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory());
    if (names.length === 0) return null;
    return path.join(dir, names[0], "world.yaml");
  } catch {
    return null;
  }
}

/** 极简 YAML 子集：只认 specialWeeks 下的 `- { start: "...", end: "...", kind: ... }`。格式不对返回 null。 */
export function parseWorldYaml(text: string): SpecialWeek[] | null {
  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((l) => /^specialWeeks:\s*(#.*)?$/.test(l));
  if (idx < 0) return null;
  const weeks: SpecialWeek[] = [];
  for (let i = idx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const open = line.indexOf("{");
    const close = line.lastIndexOf("}");
    if (!/^\s+-\s+\{/.test(line) || close < open || open < 0) return null;
    const body = line.slice(open + 1, close);
    const get = (key: string): string | undefined => {
      const m = body.match(new RegExp(`\\b${key}\\s*:\\s*(?:"([^"]*)"|'([^']*)'|([^,\\s}]+))`));
      return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
    };
    const start = get("start");
    const end = get("end");
    const kind = get("kind");
    if (!start || !end || !kind || !SPECIAL_KINDS.has(kind)) return null;
    if (!ISO_DATE.test(start) || !ISO_DATE.test(end)) return null;
    if (Number.isNaN(Date.parse(`${start}T00:00:00Z`)) || Number.isNaN(Date.parse(`${end}T00:00:00Z`))) return null;
    if (start > end) return null;
    weeks.push({ start, end, kind: kind as SpecialWeekKind });
  }
  return weeks.length > 0 ? weeks : null;
}

function loadWeeks(): SpecialWeek[] | null {
  const file = firstWorldYaml(resolveRoot());
  if (!file) return null;
  if (weekCache.has(file)) return weekCache.get(file) ?? null;
  let weeks: SpecialWeek[] | null = null;
  try {
    weeks = parseWorldYaml(fs.readFileSync(file, "utf-8"));
  } catch {
    weeks = null;
  }
  weekCache.set(file, weeks);
  return weeks;
}

// 学期配置覆盖的时间跨度：超出跨度 = 没有学期数据，不再假装在上课
function inTermSpan(dateStr: string, weeks: SpecialWeek[] | null): boolean {
  if (!weeks || weeks.length === 0) return false;
  let min = weeks[0].start;
  let max = weeks[0].end;
  for (const w of weeks) {
    if (w.start < min) min = w.start;
    if (w.end > max) max = w.end;
  }
  return dateStr >= min && dateStr <= max;
}

export function specialKind(dateStr: string, weeks?: SpecialWeek[]): SpecialWeekKind | null {
  const list = weeks ?? loadWeeks();
  if (!list) return null;
  for (const w of list) {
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
  // 学期表只覆盖配置跨度内的日期；跨度外/配置缺失时回退成「只按星期几」，不再假装在上课
  if (inTermSpan(now.dateStr, loadWeeks())) {
    const schoolEnd = special === "prep" ? 18 * 60 : special === "exam" ? 16 * 60 : 15 * 60 + 20;
    const schoolStart = 8 * 60 + 10;
    if (m >= schoolStart && m < schoolEnd) return "class";
  }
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
  } else if (!inTermSpan(now.dateStr, loadWeeks())) {
    // 学期配置跨度外：与 presence() 的 free 保持一致，不声称在上课
    today = '今天没课，也没打工。';
    nowLine = '在寮。';
  } else {
    const wed = wd === 3;
    today = (wed ? '今天上课，下午三点就放了。' : '今天在学校上课，没打工。') + (wd === 1 ? '轮到我值日。' : '');
    const end = wed ? 15 * 60 : 15 * 60 + 20;
    nowLine = m < 8 * 60 + 10 ? '在寮，还没出门。' : inOpen(8 * 60 + 10, end) ? '在学校上课。' : '放学了，在寮。';
  }
  return { nowLine, todayLine: today };
}
