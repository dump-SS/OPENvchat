// 朋友圈文字版（GOAL 6.8）。posts 存 sessions/moments.jsonl。
// 内容不指向用户；图固定灰色占位；点赞她不通知；评论她有几率回一个字。

import fs from "node:fs";
import path from "node:path";
import type { LLMConfig, MomentsPost, CharacterDef, WorldDef, CharacterRuntimeState } from "./types.ts";
import { callRaw } from "./llm.ts";
import { clean } from "./cleaner.ts";
import { assemblePrompt, moodHintOf } from "./prompt.ts";
import { herNow } from "./clock.ts";
import { presence, weekendWorkFor } from "./presence.ts";
import { err, info } from "./logger.ts";

const MOMENTS_SYSTEM = `你要发一条朋友圈（文字）。这是你的生活记录，不是对他说话——不许出现"你"、不许像在跟谁对话。
参考你自己的生活（日常.md / 日程.md / 生活名词.md）：具体的人名地名店名食物名，一两句话，像随手记的。
只输出朋友圈正文，1-3 行，不要解释，不要 emoji，不要标签。`;

export function momentsFile(root: string): string {
  return path.join(root, "sessions", "moments.jsonl");
}

export function loadMoments(root: string): MomentsPost[] {
  try {
    return fs
      .readFileSync(momentsFile(root), "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as MomentsPost);
  } catch {
    return [];
  }
}

function appendMoment(root: string, post: MomentsPost): void {
  fs.mkdirSync(path.dirname(momentsFile(root)), { recursive: true });
  fs.appendFileSync(momentsFile(root), JSON.stringify(post) + "\n", "utf-8");
}

export async function maybeGenerateMoment(args: {
  cfg: LLMConfig;
  root: string;
  char: CharacterDef;
  world?: WorldDef;
  state: CharacterRuntimeState;
  chance?: number; // 默认 0.2/天
  random?: () => number;
}): Promise<MomentsPost | null> {
  const rnd = args.random ?? Math.random;
  const chance = args.chance ?? 0.2;
  if (rnd() >= chance) return null;
  const now = herNow(args.char.timezone);
  const system = assemblePrompt({
    char: args.char,
    world: args.world,
    now,
    presence: presence(now, weekendWorkFor(args.char.id)),
    state: args.state,
    nightWindow: false,
    unread: [],
    maxLines: 3,
    moodHint: moodHintOf(args.state.moodDelta),
  });
  try {
    const raw = await callRaw(args.cfg, system + "\n\n" + MOMENTS_SYSTEM, "（发一条今天的）");
    if (!raw) return null;
    const { lines } = clean(raw, 3);
    if (!lines.length) return null;
    const post: MomentsPost = {
      id: `mo-${Date.now().toString(36)}`,
      charId: args.char.id,
      text: lines.join("\n"),
      ts: now.ms,
      liked: false,
      comments: [],
    };
    appendMoment(args.root, post);
    info("moments", `${args.char.id} 发了朋友圈：${post.text.slice(0, 20)}`);
    return post;
  } catch (e) {
    err("moments", "生成失败", e);
    return null;
  }
}

export function likeMoment(root: string, postId: string): MomentsPost | null {
  return updateMoment(root, postId, (p) => {
    p.liked = !p.liked;
  });
}

export function commentMoment(root: string, postId: string, text: string): MomentsPost | null {
  return updateMoment(root, postId, (p) => {
    p.comments.push({ id: `c-${Date.now().toString(36)}`, from: "user", text, ts: Date.now() });
  });
}

export function charReplyToComment(root: string, postId: string, text: string): MomentsPost | null {
  return updateMoment(root, postId, (p) => {
    p.comments.push({ id: `c-${Date.now().toString(36)}`, from: "char", text, ts: Date.now() });
  });
}

function updateMoment(root: string, postId: string, fn: (p: MomentsPost) => void): MomentsPost | null {
  const posts = loadMoments(root);
  const idx = posts.findIndex((p) => p.id === postId);
  if (idx < 0) return null;
  fn(posts[idx]);
  fs.writeFileSync(momentsFile(root), posts.map((p) => JSON.stringify(p)).join("\n") + "\n", "utf-8");
  return posts[idx];
}
