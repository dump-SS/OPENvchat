// 发言调度器（GOAL 6.1）。主动消息与被动回复同一个决策点。
// 输入：她的时间、在场状态、关系档位、上次交互、待回队列、情绪、几率参数。
// 输出：speak / silence / delayed。沉默不是错误。

import type { CharacterRuntimeState, PresenceState, RelationTier } from "./types.ts";
import type { HerNow } from "./clock.ts";
import { isHighPressure } from "./presence.ts";

const TIER_PARAMS: Record<RelationTier, { coeff: number; maxSilentDays: number; dailyCap: number }> = {
  疏远: { coeff: 0.5, maxSilentDays: 5, dailyCap: 1 },
  普通: { coeff: 1.0, maxSilentDays: 3, dailyCap: 3 },
  靠近: { coeff: 1.5, maxSilentDays: 1, dailyCap: 4 },
  亲密: { coeff: 2.0, maxSilentDays: 0, dailyCap: 5 },
};

// 时段基线（6.1）：±25 分钟内视为窗口
const WINDOWS: { at: number; chance: number; label: string }[] = [
  { at: 6 * 60 + 40, chance: 0.25, label: "刚醒" },
  { at: 12 * 60 + 35, chance: 0.4, label: "午休" },
  { at: 17 * 60 + 20, chance: 0.35, label: "放学" },
  { at: 21 * 60 + 10, chance: 0.55, label: "晚上" },
  { at: 23 * 60 + 20, chance: 0.3, label: "睡前" },
];

// 验收/调试用：DREAMCHAT_FORCE_WINDOW="hh:mm,chance,label" 强制一个窗口（覆盖窗口表）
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

export type Decision =
  | { action: "speak"; reason: string; kind: "reply" | "proactive" | "topicFollowup" }
  | { action: "silence"; reason: string }
  | { action: "delayed"; reason: string; dueMs: number };

export interface SchedulerInput {
  now: HerNow;
  presence: PresenceState;
  tier: RelationTier;
  state: CharacterRuntimeState;
  hasPendingUser: boolean; // 有用户消息待回
  pendingDue: number | null; // 待回队列预定时间
  recentProactive: string[]; // 最近 5 条主动消息（去重参考）
  random?: () => number;
}

export function decide(input: SchedulerInput): Decision {
  const rnd = input.random ?? Math.random;
  const { now, presence: p, tier, state } = input;
  const params = TIER_PARAMS[tier];

  // —— 1. 有用户消息待回 ——
  if (input.hasPendingUser) {
    if (p === "free") return { action: "speak", reason: "有空，回他", kind: "reply" };
    if (p === "sleeping") {
      // 醒后白天补回：预定到明天早上 07:30（她那边）
      const tomorrow = new Date(now.ms + 24 * 3600_000).toISOString().slice(0, 10);
      const due = Date.parse(`${tomorrow}T07:30:00+09:00`);
      return { action: "delayed", reason: "睡着，明早补回", dueMs: due };
    }
    // class/work：不立即回。状态结束（free）由外层 tick 再触发。
    return { action: "silence", reason: "忙，等状态结束再回" };
  }
  if (input.pendingDue && input.pendingDue <= now.ms && p === "free") {
    return { action: "speak", reason: "补回时机到", kind: "reply" };
  }

  // —— 2. 睡着不主动 ——
  if (p === "sleeping") return { action: "silence", reason: "睡着" };

  // —— 3. 主动窗口判定 ——
  const win = WINDOWS.find((w) => Math.abs(now.minutes - w.at) <= 25);
  if (!win) return { action: "silence", reason: "无窗口" };

  // 每日上限
  if (state.proactiveCountToday >= params.dailyCap) {
    return { action: "silence", reason: `今日已达上限 ${params.dailyCap}` };
  }
  // 同一窗口一天只掷一次（掷过即记，无论中没中）
  const winKey = `${now.dateStr}#${win.at}`;
  if (!(state.rolledWindows ?? []).includes(winKey)) {
    state.rolledWindows = [...(state.rolledWindows ?? []).slice(-10), winKey];
  } else {
    return { action: "silence", reason: "该窗口今天已掷过" };
  }

  // 概率：基线 × 档位系数 × 高压修正(×0.3) × 情绪系数
  let chance = win.chance * params.coeff;
  if (isHighPressure(now.dateStr)) chance *= 0.3;
  chance *= 1 + state.moodDelta * 0.1;
  chance = Math.min(chance, 0.9);

  // 可连续沉默天数：以最近一次双向交互为基准，超了才在下一个窗口强制说话。
  // 她六小时内刚说过话时不再强制，避免刚聊完又主动冒出来。
  const daysSince = state.lastInteraction > 0
    ? Math.floor((input.now.ms - state.lastInteraction) / 86_400_000)
    : 99;
  const recentlySpoke = state.lastAssistantMessage > 0
    && input.now.ms - state.lastAssistantMessage < 6 * 3_600_000;
  const force = !recentlySpoke && daysSince > params.maxSilentDays;

  if (force || rnd() < chance) {
    return { action: "speak", reason: force ? `已沉默${daysSince}天，档位${tier}不允许` : `${win.label}窗口主动`, kind: daysSince >= 2 ? "topicFollowup" : "proactive" };
  }
  return { action: "silence", reason: `${win.label}窗口没掷中` };
}

export { TIER_PARAMS };
