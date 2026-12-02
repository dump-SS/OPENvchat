import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 数据根 = 项目根（worlds/ characters/ sessions/ config/ logs/ 都在这层）。
// 优先级：DREAMCHAT_DATA_ROOT 环境变量（Tauri 安装场景显式指定）
//        > 代码位置推导（开发场景：<root>/app/runtime -> 上两级）
//        > 两者都找不到数据目录时（安装在 Program Files 等）→ %APPDATA%/dreamchat
export function resolveRoot(): string {
  const env = process.env.DREAMCHAT_DATA_ROOT;
  if (env && env.trim()) return path.resolve(env);
  // app/runtime/paths.ts -> 上两级 = app/，再上一级 = 项目根
  const codeRoot = path.resolve(import.meta.dirname, "..", "..");
  if (fs.existsSync(path.join(codeRoot, "characters")) || fs.existsSync(path.join(codeRoot, "worlds"))) {
    return codeRoot;
  }
  const portable = path.join(os.homedir(), "AppData", "Roaming", "dreamchat");
  fs.mkdirSync(portable, { recursive: true });
  return portable;
}

export function dataPaths(root: string) {
  return {
    characters: path.join(root, "characters"),
    worlds: path.join(root, "worlds"),
    sessions: path.join(root, "sessions"),
    config: path.join(root, "config"),
    logs: path.join(root, "logs"),
  };
}

export function charPaths(root: string, charId: string) {
  const base = path.join(root, "characters", charId);
  return {
    base,
    state: path.join(base, "状态.json"), // 运行时状态（新建文件，红线允许）
    unread: path.join(base, "未读.md"),
    pendingReply: path.join(base, "待回.md"),
    sessionDir: path.join(root, "sessions", charId),
    summary: path.join(root, "sessions", charId, "summary.md"),
  };
}
