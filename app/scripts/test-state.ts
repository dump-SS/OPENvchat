// 当下状态层实测：连续生成主动消息，验证去重与日程一致性
import { App } from "../runtime/app.ts";

const events: { char: string; text: string }[] = [];
const app = new App((e) => {
  if (e.type === "message" && e.message.role === "assistant" && e.message.kind === "normal") {
    events.push({ char: e.message.charId, text: e.message.text });
    console.log(`[${e.message.charId}] ${e.message.text}`);
  }
});
await app.start();
await new Promise((r) => setTimeout(r, 8000)); // 等补发

for (const id of ["诗梦", "叶梦"]) {
  const rt = (app as unknown as { chars: Map<string, { def: { id: string } }> }).chars.get(id) as never;
  for (let i = 0; i < 2; i++) {
    console.log(`--- ${id} 主动消息 #${i + 1} ---`);
    await (app as unknown as { generateProactive: (rt: never, t: boolean) => Promise<void> }).generateProactive(rt, false);
    await new Promise((r) => setTimeout(r, 20000));
  }
}

console.log("=== 汇总 ===");
for (const e of events) console.log(`${e.char}: ${e.text}`);
app.stop();
setTimeout(() => process.exit(0), 200);
