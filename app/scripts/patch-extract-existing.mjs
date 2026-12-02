// 一次性补丁：memory.ts 的 extractMemory 增加已有记忆注入（生成侧去重）
import fs from "node:fs";

let s = fs.readFileSync("runtime/memory.ts", "utf8");

const oldFn = `export async function extractMemory(
  cfg: LLMConfig,
  messages: ChatMessage[],
): Promise<ExtractResult> {
  const transcript = messages
    .slice(-40)
    .map((m) => \`\${m.role === "user" ? "他" : "她"}：\${m.text}\`)
    .join("\\n");
  if (!transcript.trim()) return { memories: [], moodDelta: 0, pendingTopics: [] };
  const raw = await callRaw(cfg, EXTRACT_SYSTEM, transcript);`;

const newFn = `export async function extractMemory(
  cfg: LLMConfig,
  messages: ChatMessage[],
  existing: string[] = [],
): Promise<ExtractResult> {
  const transcript = messages
    .slice(-40)
    .map((m) => \`\${m.role === "user" ? "他" : "她"}：\${m.text}\`)
    .join("\\n");
  if (!transcript.trim()) return { memories: [], moodDelta: 0, pendingTopics: [] };
  // 已有记忆喂给提取模型：换措辞的复述在生成侧就被拦下（写入侧仍有确定性闸门兜底）
  const existingBlock = existing.length
    ? \`\\n\\n以下是已有记忆条目，语义重复的不要输出：\${existing.map((e) => \`\\n- \${e}\`).join("")}\`
    : "";
  const raw = await callRaw(cfg, EXTRACT_SYSTEM + existingBlock, transcript);`;

if (!s.includes(oldFn)) {
  console.error("OLD FN NOT FOUND");
  process.exit(1);
}
s = s.split(oldFn).join(newFn);
fs.writeFileSync("runtime/memory.ts", s);
console.log("extractMemory patched ✓");
