// T-002：学期特殊周从代码挪到 world.yaml，缺失/写坏时安全退化，不抛异常。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers.ts";
import { herNow, TZ_HER } from "../runtime/clock.ts";
import { isHighPressure, presence, specialKind, type SpecialWeek } from "../runtime/presence.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
const WORLD_YAML = path.join(REPO_ROOT, "worlds", "日和山", "world.yaml");
const ORIG_DATA_ROOT = process.env.DREAMCHAT_DATA_ROOT;

function withTempRoot(fn: () => void, setup?: (root: string) => void): void {
  const root = tmpRoot("dreamchat-presence-");
  setup?.(root);
  process.env.DREAMCHAT_DATA_ROOT = root;
  try {
    fn();
  } finally {
    if (ORIG_DATA_ROOT === undefined) delete process.env.DREAMCHAT_DATA_ROOT;
    else process.env.DREAMCHAT_DATA_ROOT = ORIG_DATA_ROOT;
  }
}

function writeWorldYaml(root: string, text: string): void {
  const dir = path.join(root, "worlds", "日和山");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "world.yaml"), text, "utf-8");
}

function at(dateStr: string, hh: number): ReturnType<typeof herNow> {
  return herNow(TZ_HER, Date.parse(`${dateStr}T${String(hh).padStart(2, "0")}:00:00+09:00`));
}

const copyRepoYaml = (root: string) => writeWorldYaml(root, fs.readFileSync(WORLD_YAML, "utf-8"));

test("T-002 2026-11-17（期中周）→ exam", () => {
  withTempRoot(() => {
    assert.equal(specialKind("2026-11-17"), "exam");
    assert.equal(isHighPressure("2026-11-17"), true);
    assert.equal(specialKind("2026-11-07"), "festival");
    assert.equal(specialKind("2026-12-25"), "break");
  }, copyRepoYaml);
});

test("T-002 2027-03-01（配置里没有的日期）→ null，且 presence() 不再返回 class", () => {
  withTempRoot(() => {
    assert.equal(specialKind("2027-03-01"), null);
    assert.equal(isHighPressure("2027-03-01"), false);
    assert.equal(presence(at("2027-03-01", 10), true), "free");
    // 学期跨度内的普通上课周仍按原时段判定（没有过度退化）
    assert.equal(specialKind("2026-11-10"), null);
    assert.equal(presence(at("2026-11-10", 10), true), "class");
  }, copyRepoYaml);
});

test("T-002 world.yaml 缺失或写坏 → 全部返回 null，不抛异常", () => {
  // 缺失
  withTempRoot(() => {
    assert.equal(specialKind("2026-11-17"), null);
    assert.equal(isHighPressure("2026-11-17"), false);
    assert.equal(presence(at("2026-11-17", 10), true), "free");
  });
  // 写坏：语法、非法日期、未知 kind
  const bads = [
    "这不是 yaml",
    'specialWeeks:\n  - { start: "2026-99-99", end: "2026-11-20", kind: exam }',
    'specialWeeks:\n  - { start: "2026-11-16", end: "2026-11-20", kind: unknown }',
  ];
  for (const bad of bads) {
    withTempRoot(() => {
      assert.equal(specialKind("2026-11-17"), null);
      assert.equal(isHighPressure("2026-11-17"), false);
      assert.equal(presence(at("2026-11-17", 10), true), "free");
    }, (root) => writeWorldYaml(root, bad));
  }
});

test("T-002 显式传 weeks 时不读磁盘", () => {
  const weeks: SpecialWeek[] = [{ start: "2026-11-17", end: "2026-11-17", kind: "exam" }];
  withTempRoot(() => {
    assert.equal(specialKind("2026-11-17", weeks), "exam");
    assert.equal(specialKind("2026-11-18", weeks), null);
    assert.equal(specialKind("2026-11-17", []), null);
  }, (root) => writeWorldYaml(root, "这不是 yaml"));
});
