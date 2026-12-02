// 冷启动 + 离线补发（GOAL 6.10）。
// 启动时：读上次运行截止 → 按她的日程+时段几率模拟"该说过的话" → 带历史时间戳写入。
// 第一条消息永远不该是空的：首次运行必给她昨天下午的一句话。

import type { LLMConfig, CharacterDef, WorldDef, CharacterRuntimeState } from "./types.ts";
import { herNow, herTimeToEpoch } from "./clock.ts";
import { callRaw } from "./llm.ts";
import { clean } from "./cleaner.ts";
import { assemblePrompt, moodHintOf } from "./prompt.ts";
import { presence, isHighPressure, weekendWorkFor } from "./presence.ts";
import { err, info } from "./logger.ts";

const WINDOWS = [
  { at: 6 * 60 + 40, chance: 0.25, label: "早上刚醒" },
  { at: 12 * 60 + 35, chance: 0.4, label: "午休" },
  { at: 17 * 60 + 20, chance: 0.35, label: "放学" },
  { at: 21 * 60 + 10, chance: 0.55, label: "晚上" },
  { at: 23 * 60 + 20, chance: 0.3, label: "睡前" },
];
// 验收/调试：与 scheduler 相同的强制窗口
{
  const fw = process.env.DREAMCHAT_FORCE_WINDOW;
  if (fw) {
    const [hm, ch, label] = fw.split(",");
    const [h, m] = hm.split(":").map(Number);
    if (!Number.isNaN(h) && !Number.isNaN(m)) {
      WINDOWS.length = 0;
      WINDOWS.push({ at: h * 60 + m, chance: Number(ch) || 0.5, label: label || "测试窗口" });
    }
  }
}

export interface CatchupMessage {
  text: string;
  ts: number; // 历史时间戳（她那边窗口时刻 → epoch）
}

export async function runCatchup(args: {
  cfg: LLMConfig;
  char: CharacterDef;
  world?: WorldDef;
  state: CharacterRuntimeState;
  random?: () => number;
}): Promise<CatchupMessage[]> {
  const rnd = args.random ?? Math.random;
  const { cfg, char, world, state } = args;
  const out: CatchupMessage[] = [];
  const now = herNow(char.timezone);

  // 上次运行截止：没记录（首次运行）→ 补昨天下午的一句（GOAL：第一条消息永远不空）
  const firstRun = state.lastRunEnd === 0;
  const since = firstRun ? now.ms - 20 * 3600_000 : state.lastRunEnd;

  // 逐天扫窗口
  let dayMs = since;
  const cappedEnd = now.ms;
  let scanned = 0;
  while (dayMs < cappedEnd && scanned < 10) {
    const day = herNow(char.timezone, dayMs);
    for (const w of WINDOWS) {
      const winMs = herTimeToEpoch(day.dateStr, Math.floor(w.at / 60), w.at % 60, char.timezone);
      if (winMs <= since || winMs > cappedEnd) continue;
      const p = presence(herNow(char.timezone, winMs), weekendWorkFor(char.id));
      if (p === "sleeping") continue;
      let chance = w.chance * (char.tier === "亲密" ? 2 : char.tier === "靠近" ? 1.5 : char.tier === "疏远" ? 0.5 : 1);
      if (isHighPressure(day.dateStr)) chance *= 0.3;
      // 首次运行强制补昨天最近的一个可用窗口
      const force = firstRun && out.length === 0;
      if (force || rnd() < chance) {
        const text = await generateOne(cfg, char, world, state, winMs, w.label);
        if (text) out.push({ text, ts: winMs });
        if (out.length >= 3) break; // 补发上限 3 条，防刷屏
      }
    }
    dayMs += 24 * 3600_000;
    scanned++;
  }
  info("catchup", `${char.id}: 补发 ${out.length} 条`);
  return out;
}

async function generateOne(
  cfg: LLMConfig,
  char: CharacterDef,
  world: WorldDef | undefined,
  state: CharacterRuntimeState,
  atMs: number,
  windowLabel: string,
): Promise<string | null> {
  const now = herNow(char.timezone, atMs);
  const system = assemblePrompt({
    char,
    world,
    now,
    presence: presence(now, weekendWorkFor(char.id)),
    state,
    nightWindow: now.hour >= 23 || now.hour === 0,
    unread: [],
    maxLines: 3,
    moodHint: moodHintOf(state.moodDelta),
  });
  const user = `（系统注入，不是他说的话）现在是${windowLabel}，你想主动给他发一条微信。只输出你要发的内容，1-3条，每条一行。不要解释。`;
  try {
    const raw = await callRaw(cfg, system, user);
    if (!raw) return null;
    const { lines } = clean(raw, 3);
    return lines.length ? lines.join("\n") : null;
  } catch (e) {
    err("catchup", `生成失败 @${windowLabel}`, e);
    return null;
  }
}
