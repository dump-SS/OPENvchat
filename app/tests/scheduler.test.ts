// T-001：强制主动的基准是最近双向交互，不是只更新于主动发言的旧日期。
import { test } from "node:test";
import assert from "node:assert/strict";
import { herNow, TZ_HER, type HerNow } from "../runtime/clock.ts";
import { decide, type SchedulerInput } from "../runtime/scheduler.ts";
import type { CharacterRuntimeState } from "../runtime/types.ts";
import { baseState } from "./helpers.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (iso: string): HerNow => herNow(TZ_HER, Date.parse(iso));

// 0.999 高于调度器上限 0.9：默认不靠随机命中发言，只有 force 才能让 speak 出现。
function makeInput(
  now: HerNow,
  state: CharacterRuntimeState,
  random: () => number = () => 0.999,
): SchedulerInput {
  return {
    now,
    presence: "free",
    tier: "普通",
    state,
    hasPendingUser: false,
    pendingDue: null,
    recentProactive: [],
    random,
  };
}

test("T-001 连续 3 天用户来聊：旧的 lastProactiveDay 不得触发强制主动", () => {
  const state = { ...baseState(), lastProactiveDay: "2026-12-01" };
  for (const iso of [
    "2026-12-15T21:10:00+09:00",
    "2026-12-16T21:10:00+09:00",
    "2026-12-17T21:10:00+09:00",
  ]) {
    const now = at(iso);
    state.lastInteraction = now.ms - HOUR;
    state.lastAssistantMessage = now.ms - 7 * HOUR; // 已超出 6 小时短路窗口，隔离验证基准

    const decision = decide(makeInput(now, state));
    assert.equal(decision.action, "silence", `${iso} 不应被旧日期强制触发：${JSON.stringify(decision)}`);
  }
});

test("T-001 用户消失 4 天：即使主动记录很新，也必须在窗口强制触发", () => {
  const now = at("2026-12-15T21:10:00+09:00");
  const state = {
    ...baseState(),
    lastProactiveDay: "2026-12-14",
    lastInteraction: now.ms - 4 * DAY,
    lastAssistantMessage: now.ms - 5 * DAY,
  };

  const decision = decide(makeInput(now, state));
  assert.equal(decision.action, "speak", JSON.stringify(decision));
  if (decision.action === "speak") {
    assert.equal(decision.kind, "topicFollowup");
    assert.match(decision.reason, /已沉默4天/);
  }
});

test("T-001 她 2 小时前刚说过话：即使交互已超沉默上限也不强制", () => {
  const now = at("2026-12-15T21:10:00+09:00");
  const state = {
    ...baseState(),
    lastProactiveDay: "2026-12-01",
    lastInteraction: now.ms - 4 * DAY,
    lastAssistantMessage: now.ms - 2 * HOUR,
  };

  const decision = decide(makeInput(now, state));
  assert.equal(decision.action, "silence", JSON.stringify(decision));
});

test("T-001 短路边界：差 1 毫秒到 6 小时仍抑制，满 6 小时恢复强制", () => {
  const now = at("2026-12-15T21:10:00+09:00");
  const base = {
    ...baseState(),
    lastProactiveDay: "2026-12-01",
    lastInteraction: now.ms - 4 * DAY,
  };

  const justInside = decide(makeInput(now, { ...base, lastAssistantMessage: now.ms - (6 * HOUR - 1) }));
  assert.equal(justInside.action, "silence", JSON.stringify(justInside));

  const atBoundary = decide(makeInput(now, { ...base, lastAssistantMessage: now.ms - 6 * HOUR }));
  assert.equal(atBoundary.action, "speak", JSON.stringify(atBoundary));
  if (atBoundary.action === "speak") {
    assert.match(atBoundary.reason, /已沉默4天/);
  }
});

test("T-001 正常随机路径仍在：刚交互过但窗口掷中时仍可主动", () => {
  const now = at("2026-12-15T21:10:00+09:00");
  const state = {
    ...baseState(),
    lastProactiveDay: "2026-12-01",
    lastInteraction: now.ms - HOUR,
    lastAssistantMessage: now.ms - 7 * HOUR,
  };

  const decision = decide(makeInput(now, state, () => 0));
  assert.equal(decision.action, "speak", JSON.stringify(decision));
  if (decision.action === "speak") {
    assert.equal(decision.kind, "proactive");
    assert.doesNotMatch(decision.reason, /已沉默/);
  }
});
