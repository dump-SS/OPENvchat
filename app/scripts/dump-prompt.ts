// 隔离核验用：dump 每个角色实际注入的完整 system prompt
import { assemblePrompt } from "../runtime/prompt.ts";
import { loadCharacter, loadWorlds, buildCharWorld } from "../runtime/characters.ts";
import { herNow } from "../runtime/clock.ts";
import { presence } from "../runtime/presence.ts";
import fs from "node:fs";
import path from "node:path";

const root = resolveRoot();
function resolveRoot(): string {
  return path.resolve(import.meta.dirname, "..", "..");
}

const worlds = loadWorlds(root);
const chars = ["诗梦", "叶梦"];
const outDir = path.join(root, "docs", "隔离核验");
fs.mkdirSync(outDir, { recursive: true });

for (const id of chars) {
  const char = loadCharacter(root, id);
  if (!char) { console.error(`${id}: 加载失败`); continue; }
  const now = herNow(char.timezone);
  const state = {
    moodDelta: 0, lastInteraction: 0, lastUserMessage: 0, lastAssistantMessage: 0,
    lastProactiveDay: "", proactiveCountToday: 0, lastRunEnd: 0, highPressure: false, recalledByUser: [],
  };
  const prompt = assemblePrompt({
    char, world: buildCharWorld(char, worlds), now, presence: presence(now),
    state, nightWindow: false, unread: [], maxLines: 3, moodHint: "平常",
  });
  const file = path.join(outDir, `${id}_prompt.txt`);
  fs.writeFileSync(file, prompt, "utf-8");
  console.log(`${id}: ${prompt.length} 字符 -> ${file}`);
  // 顺带列出该角色加载了哪些文件名（含 world）
  console.log(`${id} files: ${Object.keys(char.files).join(", ")}`);
  console.log(`${id} world: ${worlds[0]?.id} [${Object.keys(worlds[0]?.files ?? {}).join(", ")}]`);
}
