// 日志：所有错误只进这里，绝不进 UI（红线②）。
import fs from "node:fs";
import path from "node:path";

let logFile: string | null = null;

export function initLog(root: string): void {
  const dir = path.join(root, "logs");
  fs.mkdirSync(dir, { recursive: true });
  logFile = path.join(dir, `runtime-${new Date().toISOString().slice(0, 10)}.log`);
}

export function log(level: "INFO" | "WARN" | "ERROR", tag: string, msg: string): void {
  const line = `[${new Date().toISOString()}] [${level}] [${tag}] ${msg}\n`;
  try {
    if (logFile) fs.appendFileSync(logFile, line);
  } catch {
    // 日志失败无处可去，吞掉
  }
  if (level === "ERROR") console.error(line.trim());
}

export const err = (tag: string, msg: string, e?: unknown) =>
  log("ERROR", tag, e instanceof Error ? `${msg}: ${e.message}` : e ? `${msg}: ${String(e)}` : msg);
export const info = (tag: string, msg: string) => log("INFO", tag, msg);
