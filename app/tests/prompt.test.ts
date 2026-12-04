// A2：状态块必须有两个时间且标归属，不能是裸时间戳。
// A14：生成器不能拿到标签 / 意图 / 结论。
import { test } from "node:test";
import assert from "node:assert/strict";
import { assemblePrompt } from "../runtime/prompt.ts";
import { herNow, TZ_HER } from "../runtime/clock.ts";
import { makeChar, makeWorld, baseState } from "./helpers.ts";

const now = herNow(TZ_HER, Date.parse("2026-10-27T15:51:00Z")); // 东京 10-28 00:51

function build(over: Partial<Parameters<typeof assemblePrompt>[0]> = {}): string {
  return assemblePrompt({
    char: makeChar(),
    world: makeWorld(),
    now,
    presence: "free",
    state: baseState(),
    nightWindow: false,
    unread: [],
    maxLines: 3,
    moodHint: "平常",
    recentSaid: ["早上雾很大。", "看不见海。"],
    ...over,
  });
}

test("A2 状态块置顶，且两个时间都标了归属", () => {
  const p = build();
  const firstLayer = p.split("\n")[0];
  assert.ok(firstLayer.includes("当下状态"), `首层是：${firstLayer}`);

  assert.ok(p.includes("她那边："));
  assert.ok(p.includes("（东京）"));
  assert.ok(p.includes("他那边："));
  assert.ok(p.includes("比她慢一小时"));
  assert.ok(!p.includes("undefined"));
});

test("A2 两个时间的时差是 1 小时，日期差一天", () => {
  const p = build();
  const herLine = p.split("\n").find((l) => l.startsWith("她那边："))!;
  const himLine = p.split("\n").find((l) => l.startsWith("他那边："))!;
  assert.ok(herLine.includes("00:51"));
  assert.ok(himLine.includes("23:51"));
  assert.ok(herLine.includes("2026-10-28"));
  assert.ok(himLine.includes("2026-10-27"));
});

test("A2 状态块不在预算砍序里（给超长输入也还在）", () => {
  const longMemory = "- 一条很长的记忆。".repeat(3000); // 远超 22000 字符预算
  const p = build({ char: makeChar({ files: { ...makeChar().files, MEMORY: longMemory } }) });
  assert.ok(p.includes("当下状态"));
  assert.ok(p.includes("她那边："));
});

test("A14 生成器拿不到标签 / 意图 / 数值型关系结论", () => {
  const p = build();
  const forbidden = [
    "intent",
    "Intent",
    "weight:",
    "tags:",
    "closeness",
    "warmth",
    "importance",
    "confidence",
    "PrivateAfterthought",
    "RelationshipState",
  ];
  for (const word of forbidden) {
    assert.ok(!p.includes(word), `prompt 里出现了标签词：${word}`);
  }
});

test("A14 去重源是「最近说过的话」，且带明确指令", () => {
  const p = build();
  assert.ok(p.includes("她最近说过"));
  assert.ok(p.includes("早上雾很大。"));
  assert.ok(p.includes("不要在消息里复述这些元信息"));
});
