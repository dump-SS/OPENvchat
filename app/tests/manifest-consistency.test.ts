// manifest 一致性：manifest 里列的文件必须真实存在（运行时文件除外）。
//
// 为什么需要这条：loadCharacter 对不存在的文件是**静默跳过**的（`if (!fs.existsSync(p)) continue`）。
// 也就是说，如果 manifest 列了某个设定文件但仓库里没有，应用不报错、界面正常、测试全绿，
// 但角色的 prompt 会少一整层——而且排查起来毫无线索。
// 这条断言在 CI 里跑，校验的是队友 clone 下来的那份数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseManifest } from "../runtime/characters.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

// 运行时文件由应用首次保存时生成，clone 后本来就不存在
const RUNTIME_ALLOWLIST = new Set(["状态.json", "未读.md", "待回.md"]);

function listDirs(p: string): string[] {
  if (!fs.existsSync(p)) return [];
  return fs.readdirSync(p).filter((d) => fs.statSync(path.join(p, d)).isDirectory());
}

test("manifest 引用的设定文件必须真实存在（运行时文件除外）", () => {
  const problems: string[] = [];
  const charDirs = listDirs(path.join(ROOT, "characters"));

  // 防止这条断言变成空转：如果一个角色目录都没扫到，它会永远绿
  assert.ok(charDirs.length > 0, `没扫到任何角色目录，ROOT=${ROOT}`);

  for (const id of charDirs) {
    const mf = path.join(ROOT, "characters", id, "manifest.yaml");
    if (!fs.existsSync(mf)) {
      problems.push(`characters/${id}: 缺 manifest.yaml`);
      continue;
    }
    const m = parseManifest(fs.readFileSync(mf, "utf-8"));
    if (!m) {
      problems.push(`characters/${id}: manifest.yaml 解析失败`);
      continue;
    }

    for (const name of m.private) {
      if (RUNTIME_ALLOWLIST.has(name)) continue;
      if (!fs.existsSync(path.join(ROOT, "characters", id, name))) {
        problems.push(`characters/${id}: private 列了 ${name}，但文件不存在`);
      }
    }

    for (const name of m.worldFiles) {
      if (!fs.existsSync(path.join(ROOT, "worlds", m.world, name))) {
        problems.push(`characters/${id}: world 列了 ${name}，但 worlds/${m.world}/ 下没有`);
      }
    }
  }

  assert.deepEqual(problems, [], `manifest 与实际文件不一致：\n${problems.join("\n")}`);
});
