// 记忆系统验证脚本。用法：
//   tsx scripts/test-memory.ts send "消息内容"   —— 发一条用户消息，等回复+提取，打印条目数
//   tsx scripts/test-memory.ts idle              —— 只启动+空转几个 tick，不打扰（重启等效）
import fs from "node:fs";
import { App } from "../runtime/app.ts";

const mode = process.argv[2] ?? "idle";
const msg = process.argv[3] ?? "";
const root = process.env.DREAMCHAT_DATA_ROOT ?? ".";

const countAuto = (id: string): number => {
  const md = fs.readFileSync(`${root}/characters/${id}/MEMORY.md`, "utf8");
  let inAuto = false;
  let n = 0;
  for (const line of md.split("\n")) {
    if (line.startsWith("## ")) inAuto = line.includes("自动提取");
    else if (inAuto && line.startsWith("- ")) n++;
  }
  return n;
};

const app = new App((e) => {
  if (e.type === "message" && e.message.role === "assistant" && e.message.kind === "normal") {
    console.log(`  [回复] ${e.message.text.slice(0, 36)}`);
  }
});
await app.start();
await new Promise((r) => setTimeout(r, 2000));

const before1 = countAuto("诗梦");
const before2 = countAuto("叶梦");
console.log(`[run:${mode}] 开始 诗梦自动条目=${before1} 叶梦自动条目=${before2}`);

if (mode === "send" && msg) {
  await (app as unknown as { onUserMessage: (c: string, t: string) => Promise<void> }).onUserMessage("诗梦", msg);
  // tick 周期 20s + 暂停阈值 8s（测试 env），等待提取发生在某个 tick 上
  await new Promise((r) => setTimeout(r, 30000));
  const a1 = countAuto("诗梦");
  console.log(`[run:${mode}] 提取后 诗梦自动条目=${a1} 叶梦自动条目=${countAuto("叶梦")}`);
}

await new Promise((r) => setTimeout(r, 2000));
app.stop();
process.exit(0);
