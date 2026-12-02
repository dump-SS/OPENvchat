// 一次性补丁：memory.ts 导出 getExistingBullets；app.ts 提取时传入
import fs from "node:fs";

let m = fs.readFileSync("runtime/memory.ts", "utf8");
if (!m.includes("getExistingBullets")) {
  const anchor = "export interface MemoryWriteStats {";
  const helper = `export function getExistingBullets(charDir: string): string[] {
  const file = path.join(charDir, "MEMORY.md");
  const md = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  return parseMemorySections(md)
    .flatMap((s) => s.lines)
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2).trim())
    .slice(-20);
}

`;
  if (!m.includes(anchor)) {
    console.error("anchor missing in memory.ts");
    process.exit(1);
  }
  m = m.replace(anchor, helper + anchor);
  fs.writeFileSync("runtime/memory.ts", m);
  console.log("memory.ts: getExistingBullets exported");
}

let a = fs.readFileSync("runtime/app.ts", "utf8");
if (!a.includes("getExistingBullets")) {
  a = a.replace(
    'import { extractMemory, appendMemories } from "./memory.ts";',
    'import { extractMemory, appendMemories, getExistingBullets } from "./memory.ts";'
  );
  a = a.replace(
    "const result = await extractMemory(this.cfg, seg);",
    "const result = await extractMemory(this.cfg, seg, getExistingBullets(rt.def.dir));"
  );
  fs.writeFileSync("runtime/app.ts", a);
  console.log("app.ts wired");
}
