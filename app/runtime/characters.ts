// 角色与世界加载。读 characters/<id>/ 与 worlds/<id>/ 的全部 md 文件（只读，红线）。
// 关系档位从 关系.md 的「当前档位 = **xx**」行解析（6.1：调度器读它）。

import fs from "node:fs";
import path from "node:path";
import { TZ_HER } from "./clock.ts";
import type { CharacterDef, CharacterRuntimeState, RelationTier, WorldDef } from "./types.ts";
import { charPaths } from "./paths.ts";

const TIERS: RelationTier[] = ["疏远", "普通", "靠近", "亲密"];

// —— manifest：显式隔离声明 ——

export interface CharManifest {
  world: string;
  private: string[]; // 角色目录内的文件名（相对路径）
  worldFiles: string[]; // 世界层的文件名
}

// 极简 YAML 子集解析：只认 manifest.yaml 的固定结构（world: / reads: 下 private: [...] world: [...]）
export function parseManifest(text: string): CharManifest | null {
  const out: CharManifest = { world: "", private: [], worldFiles: [] };
  let matched = false;
  const list = (line: string): string[] => {
    const m = line.match(/\[([^\]]*)\]/);
    if (!m) return [];
    return m[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  };
  for (const line of text.split(/\r?\n/)) {
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^world:\s*(.+)$/))) { out.world = m[1].trim(); matched = true; continue; }
    if ((m = line.match(/^\s+private:\s*\[/))) { out.private = list(line); matched = true; continue; }
    if ((m = line.match(/^\s+world:\s*\[/))) { out.worldFiles = list(line); matched = true; continue; }
  }
  return matched ? out : null;
}

// 私有文件名安全检查：拒绝任何路径穿越（隔离硬保证）
export function safeRelName(name: string): boolean {
  return name.length > 0 && !/[\\/]/.test(name) && !name.includes("..");
}

// 按角色 manifest 构建世界视图：只含清单内的世界文件
export function buildCharWorld(def: CharacterDef, worlds: WorldDef[]): WorldDef | undefined {
  const w = worlds.find((x) => x.id === def.manifest?.world) ?? worlds[0];
  if (!w) return undefined;
  const list = def.manifest?.worldFiles;
  if (!list) return w; // 无 manifest：旧行为全量
  const files: Record<string, string> = {};
  for (const name of list) {
    if (!safeRelName(name)) continue;
    const key = name.endsWith(".md") ? name.replace(/\.md$/, "") : name;
    if (w.files[key] !== undefined) files[key] = w.files[key];
  }
  return { id: w.id, dir: w.dir, files };
}

export function loadCharacters(root: string): CharacterDef[] {
  const dir = path.join(root, "characters");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => fs.statSync(path.join(dir, d)).isDirectory())
    .map((id) => loadCharacter(root, id))
    .filter((c): c is CharacterDef => c !== null);
}

export function loadCharacter(root: string, id: string): CharacterDef | null {
  const base = path.join(root, "characters", id);
  if (!fs.existsSync(base)) return null;

  // manifest 显式隔离：只加载清单里的文件，不在清单的一律不读
  const manifestPath = path.join(base, "manifest.yaml");
  let manifest: CharManifest | null = null;
  if (fs.existsSync(manifestPath)) {
    manifest = parseManifest(fs.readFileSync(manifestPath, "utf-8"));
  }

  const files: Record<string, string> = {};
  if (manifest) {
    for (const name of manifest.private) {
      if (!safeRelName(name)) continue; // 路径穿越拒绝
      const p = path.join(base, name);
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) continue;
      const key = name.endsWith(".md") ? name.replace(/\.md$/, "") : name;
      files[key] = fs.readFileSync(p, "utf-8");
    }
  } else {
    // 无 manifest 的角色：回退全量加载（并在文件名上标注以便排查）
    for (const f of fs.readdirSync(base)) {
      if (f.endsWith(".md")) {
        files[f.replace(/\.md$/, "")] = fs.readFileSync(path.join(base, f), "utf-8");
      }
    }
  }

  // 最小角色要求：IDENTITY / SOUL / 此刻（阶段4 验收）
  if (!files["IDENTITY"] || !files["SOUL"] || !files["此刻"]) return null;

  let name = id;
  const nameMatch = files["IDENTITY"].match(/\*\*Name:\*\*\s*([^\n，。]+)/);
  if (nameMatch) {
    const raw = nameMatch[1].trim();
    const zh = raw.match(/[\u4e00-\u9fa5]{2,4}/);
    if (zh) name = zh[0];
  }

  let tier: RelationTier = "普通";
  if (files["关系"]) {
    const m = files["关系"].match(/当前档位\s*=\s*\*{0,2}(疏远|普通|靠近|亲密)/);
    if (m && TIERS.includes(m[1] as RelationTier)) tier = m[1] as RelationTier;
  }

  return { id, name, dir: base, files, tier, timezone: TZ_HER, manifest: manifest ?? undefined };
}

export function loadWorlds(root: string): WorldDef[] {
  const dir = path.join(root, "worlds");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((d) => fs.statSync(path.join(dir, d)).isDirectory())
    .map((id) => {
      const base = path.join(dir, id);
      const files: Record<string, string> = {};
      for (const f of fs.readdirSync(base)) {
        if (f.endsWith(".md")) files[f.replace(/\.md$/, "")] = fs.readFileSync(path.join(base, f), "utf-8");
      }
      return { id, dir: base, files } as WorldDef;
    })
    .filter((w) => Object.keys(w.files).length > 0);
}

// —— 运行时状态（characters/<id>/状态.json，新建文件） ——

const DEFAULT_STATE: CharacterRuntimeState = {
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

export function loadState(root: string, charId: string): CharacterRuntimeState {
  const p = charPaths(root, charId).state;
  try {
    return { ...DEFAULT_STATE, ...JSON.parse(fs.readFileSync(p, "utf-8")) };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveState(root: string, charId: string, state: CharacterRuntimeState): void {
  const p = charPaths(root, charId).state;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(state, null, 2), "utf-8");
}
