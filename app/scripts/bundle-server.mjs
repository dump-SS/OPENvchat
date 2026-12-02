// 把 server + runtime 打成单文件 server.mjs，并复制 node.exe 作为 Tauri 侧车。
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

// 侧车输出到 src-tauri/server-bundle（tauri.conf.json 的 resources 从这里取）
const outDir = path.resolve("src-tauri/server-bundle");
fs.mkdirSync(outDir, { recursive: true });

const result = await build({
  entryPoints: ["server/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: path.join(outDir, "server.mjs"),
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  logLevel: "warning",
  metafile: false,
});

const jsSize = (fs.statSync(path.join(outDir, "server.mjs")).size / 1024 / 1024).toFixed(1);
console.log(`server.mjs 打包完成: ${jsSize} MB`);

// 前端产物一并打入（server 按自身目录的 ../dist 寻找静态文件）
if (fs.existsSync("dist")) {
  fs.rmSync(path.join(outDir, "dist"), { recursive: true, force: true });
  fs.cpSync("dist", path.join(outDir, "dist"), { recursive: true });
  console.log("dist/ 已复制进侧车");
} else {
  console.error("缺少 dist/：先 npm run build:ui");
  process.exit(1);
}

// 复制当前 node.exe（侧车宿主）
const nodeDest = path.join(outDir, "node.exe");
if (!fs.existsSync(nodeDest) || process.env.FORCE_NODE_COPY === "1") {
  fs.copyFileSync(process.execPath, nodeDest);
  console.log(`node.exe 复制完成: ${(fs.statSync(nodeDest).size / 1024 / 1024).toFixed(0)} MB`);
} else {
  console.log("node.exe 已存在，跳过复制");
}
