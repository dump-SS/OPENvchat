// A5 / A6：记忆写入侧的去重与防膨胀。全部在临时目录里跑。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { appendMemories, getExistingBullets } from "../runtime/memory.ts";
import { tmpRoot } from "./helpers.ts";

function dirWithMemory(seed = ""): string {
  const dir = tmpRoot();
  fs.writeFileSync(path.join(dir, "MEMORY.md"), seed, "utf-8");
  return dir;
}

function countBullets(dir: string): number {
  const md = fs.readFileSync(path.join(dir, "MEMORY.md"), "utf-8");
  return md.split("\n").filter((l) => l.startsWith("- ")).length;
}

test("A5 完全重复的条目不会写第二遍", () => {
  const dir = dirWithMemory("# 记忆\n\n## 原始\n\n- 他下周要考试。\n");
  const first = appendMemories(dir, ["他下周要考试。"], []);
  assert.equal(first.memAdded, 0);
  assert.equal(first.memDupDropped, 1);
});

test("A6 包含关系（换措辞的短复述）被拦下", () => {
  const dir = dirWithMemory("# 记忆\n\n## 原始\n\n- 他下周要考试。\n");
  const r = appendMemories(dir, ["他下周要考试了。"], []);
  assert.equal(r.memAdded, 0);
});

test("A6 批内互斥：同一次提取里的两条重复只留一条", () => {
  const dir = dirWithMemory("# 记忆\n");
  const r = appendMemories(dir, ["票订好了。", "票订好了。"], []);
  assert.equal(r.memAdded, 1);
  assert.equal(r.memDupDropped, 1);
});

test("A5 真新内容会写入，且第一人称不乱", () => {
  const dir = dirWithMemory("# 记忆\n\n## 原始\n\n- 他下周要考试。\n");
  const r = appendMemories(dir, ["我在书店站了很久，一本都没买。"], []);
  assert.equal(r.memAdded, 1);
  const bullets = getExistingBullets(dir);
  assert.ok(bullets.some((b) => b.includes("书店")));
});

test("A5 防膨胀：自动提取超过 60 条从最旧淘汰", () => {
  // 预置 61 条差异足够大的条目（UUID，避免被 Jaccard 判重）
  const seed = Array.from({ length: 61 }, () => `- ${randomUUID()}`).join("\n");
  const dir = dirWithMemory(`# 记忆\n\n## 2026-01-01 记下的（自动提取）\n${seed}\n`);
  assert.equal(countBullets(dir), 61);

  appendMemories(dir, [randomUUID()], []);
  assert.equal(countBullets(dir), 60);
});
