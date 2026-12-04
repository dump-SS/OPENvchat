// 测试夹具：不依赖真实角色数据，全部在临时目录里造。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CharacterDef, CharacterRuntimeState, WorldDef } from "../runtime/types.ts";
import { TZ_HER } from "../runtime/clock.ts";

export function tmpRoot(prefix = "dreamchat-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function baseState(): CharacterRuntimeState {
  return {
    moodDelta: 0,
    lastInteraction: 0,
    lastUserMessage: 0,
    lastAssistantMessage: 0,
    lastProactiveDay: "",
    proactiveCountToday: 0,
    lastRunEnd: 0,
    highPressure: false,
    recalledByUser: [],
  };
}

export function makeChar(over: Partial<CharacterDef> = {}): CharacterDef {
  return {
    id: "测试角色",
    name: "测试角色",
    dir: path.join(os.tmpdir(), "dreamchat-test-char"),
    files: {
      IDENTITY: "**Name:** 测试角色\n**Vibe:** 冷淡、话少",
      SOUL: "你话很少。",
      此刻: "在寮。",
      关系: "当前档位 = **普通**",
      日常: "便利店。",
      MEMORY: "- 他下周要考试。",
    },
    tier: "普通",
    timezone: TZ_HER,
    ...over,
  };
}

export function makeWorld(over: Partial<WorldDef> = {}): WorldDef {
  return {
    id: "测试世界",
    dir: path.join(os.tmpdir(), "dreamchat-test-world"),
    files: {
      空间: "海边的小镇。",
      日本用语: "おはよう。",
      生活名词: "便利店叫罗森。",
    },
    ...over,
  };
}

/** 在临时根下写一个符合 manifest 规则的角色目录（供 loadCharacter 测试） */
export function writeCharDir(
  root: string,
  id: string,
  files: Record<string, string>,
  manifest?: { worldId: string; privateFiles: string[]; worldFiles: string[] },
): void {
  const base = path.join(root, "characters", id);
  fs.mkdirSync(base, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(base, `${name}.md`), content, "utf-8");
  }
  if (manifest) {
    const body = [
      `world: ${manifest.worldId}`,
      "reads:",
      `  private: [${manifest.privateFiles.join(", ")}]`,
      `  world: [${manifest.worldFiles.join(", ")}]`,
    ].join("\n");
    fs.writeFileSync(path.join(base, "manifest.yaml"), body + "\n", "utf-8");
  }
}

export function writeWorldDir(root: string, id: string, files: Record<string, string>): void {
  const base = path.join(root, "worlds", id);
  fs.mkdirSync(base, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(base, `${name}.md`), content, "utf-8");
  }
}
