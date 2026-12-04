// A13：输出清洗不能误伤「表达」。技术设计 4.10「必须放过的 6 类」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { clean } from "../runtime/cleaner.ts";

test("A13 换行是表达，不是格式", () => {
  const { lines } = clean("今天有点冷。\n风很大。", 5);
  assert.deepEqual(lines, ["今天有点冷。", "风很大。"]);
});

test("A13 句号 / 无标点 / 波浪号保留", () => {
  assert.deepEqual(clean("嗯。", 3).lines, ["嗯。"]);
  assert.deepEqual(clean("随便", 3).lines, ["随便"]);
  assert.deepEqual(clean("好啊~", 3).lines, ["好啊~"]);
});

test("A13 语气词保留", () => {
  assert.deepEqual(clean("嗯嗯", 3).lines, ["嗯嗯"]);
  assert.deepEqual(clean("诶", 3).lines, ["诶"]);
});

test("A13 补单字修正保留", () => {
  assert.deepEqual(clean("落", 3).lines, ["落"]);
});

test("A13 省略号保留", () => {
  assert.deepEqual(clean("……", 3).lines, ["……"]);
});

test("A13 markdown 列表符去掉，但 *动作* 不误吃", () => {
  const r = clean("- 关东煮又上架了。", 3);
  assert.deepEqual(r.lines, ["关东煮又上架了。"]);
  const a = clean("*叹气*", 3);
  assert.deepEqual(a.lines, []);
});

test("A13 污染前缀整段丢弃", () => {
  const r = clean("好的，我来回复：今天很冷。", 3);
  assert.equal(r.polluted, true);
  assert.deepEqual(r.lines, []);
});
