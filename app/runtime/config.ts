import fs from "node:fs";
import path from "node:path";
import type { LLMConfig } from "./types.ts";

// LLM 接入配置（6.13）。只存本地 config/llm.json，不进代码。
// 红线①：模型不绑定任何厂商——这里只有空默认值，字段含义见接入页。

const DEFAULT: LLMConfig = {
  baseUrl: "",
  apiKey: "",
  modelId: "",
  contextK: 16,
  multimodal: false,
};

export function configPath(root: string): string {
  return path.join(root, "config", "llm.json");
}

export function loadLLMConfig(root: string): LLMConfig {
  try {
    const raw = fs.readFileSync(configPath(root), "utf-8");
    return { ...DEFAULT, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT };
  }
}

export function saveLLMConfig(root: string, cfg: Partial<LLMConfig>): LLMConfig {
  const merged = { ...loadLLMConfig(root), ...cfg };
  fs.mkdirSync(path.dirname(configPath(root)), { recursive: true });
  fs.writeFileSync(configPath(root), JSON.stringify(merged, null, 2), "utf-8");
  return merged;
}

export function isConfigured(cfg: LLMConfig): boolean {
  return Boolean(cfg.baseUrl && cfg.apiKey && cfg.modelId);
}
