// A8：manifest 隔离。跨角色读取在机制上不可能。
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadCharacter, loadWorlds, buildCharWorld, safeRelName } from "../runtime/characters.ts";
import { tmpRoot, writeCharDir, writeWorldDir } from "./helpers.ts";

function seedRoot(): string {
  const root = tmpRoot();
  writeWorldDir(root, "测试世界", {
    空间: "（诗梦 POV）从寮走到防波堤要二十分钟。",
    空间_共通: "（中性）海边小镇，有防波堤。",
    原作线_共通: "（中性）两人一起长大。",
    日本用语: "おはよう。",
  });
  writeCharDir(
    root,
    "诗梦",
    {
      IDENTITY: "**Name:** 柳木诗梦",
      SOUL: "冷淡。",
      此刻: "在寮。",
      故事线: "PRIVATE-MARKER-诗梦的私人线",
    },
    {
      worldId: "测试世界",
      privateFiles: ["IDENTITY.md", "SOUL.md", "此刻.md", "故事线.md"],
      worldFiles: ["空间.md", "日本用语.md", "原作线_共通.md"],
    },
  );
  writeCharDir(
    root,
    "叶梦",
    {
      IDENTITY: "**Name:** 柳木叶梦",
      SOUL: "开朗。",
      此刻: "在教室。",
    },
    {
      worldId: "测试世界",
      privateFiles: ["IDENTITY.md", "SOUL.md", "此刻.md"],
      worldFiles: ["空间_共通.md", "日本用语.md", "原作线_共通.md"],
    },
  );
  return root;
}

test("A8 叶梦拿不到诗梦的私人文件", () => {
  const root = seedRoot();
  const y = loadCharacter(root, "叶梦");
  assert.ok(y);
  const files = Object.keys(y.files);
  assert.ok(!files.includes("故事线"), "叶梦不该加载故事线");
  assert.ok(!files.includes("空间"), "叶梦不该加载诗梦 POV 的空间.md");
});

test("A8 世界视图按 manifest 过滤，跨角色文件不可见", () => {
  const root = seedRoot();
  const worlds = loadWorlds(root);
  const y = loadCharacter(root, "叶梦")!;
  const s = loadCharacter(root, "诗梦")!;

  const yWorld = buildCharWorld(y, worlds)!;
  const sWorld = buildCharWorld(s, worlds)!;

  assert.ok("空间_共通" in yWorld.files, "叶梦应读到中性空间");
  assert.ok(!("空间" in yWorld.files), "叶梦不该读到诗梦 POV 空间");
  assert.ok(!("原作线" in yWorld.files), "叶梦不该读到原作线原版");

  assert.ok("空间" in sWorld.files, "诗梦读自己的 POV 空间");
  assert.ok(!("空间_共通" in sWorld.files), "诗梦不读中性版（manifest 未列）");
});

test("A8 路径穿越被 safeRelName 拒绝", () => {
  assert.equal(safeRelName("../叶梦/SOUL.md"), false);
  assert.equal(safeRelName("..\\叶梦\\SOUL.md"), false);
  assert.equal(safeRelName("sub/SOUL.md"), false);
  assert.equal(safeRelName("SOUL.md"), true);
  assert.equal(safeRelName("故事线.md"), true);
});

test("A8 manifest 里的穿越条目不会被真的读出来", () => {
  const root = seedRoot();
  writeCharDir(
    root,
    "越权",
    { IDENTITY: "**Name:** 越权", SOUL: "x", 此刻: "x" },
    { worldId: "测试世界", privateFiles: ["../诗梦/故事线.md", "IDENTITY.md", "SOUL.md", "此刻.md"], worldFiles: [] },
  );
  const bad = loadCharacter(root, "越权")!;
  assert.ok(bad);
  assert.ok(!Object.keys(bad.files).some((k) => k.includes("故事线")));
  assert.equal(bad.files["IDENTITY"], "**Name:** 越权");
});
