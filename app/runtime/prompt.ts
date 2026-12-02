// 分层身份注入（GOAL 6.11 + 阶段0方案第2节）。
// 分层加载顺序：关系 → SOUL → 此刻 → 日程 → 空间 → 日本用语 → 生活名词 → 日常 → MEMORY → 未读 → 状态摘要 → 输出格式
// 超预算从尾部砍（MEMORY/生活名词先压——即优先压最后面的层）。

import type { CharacterDef, WorldDef, PresenceState, CharacterRuntimeState } from "./types.ts";
import { presence, todayPlan, weekendWorkFor } from "./presence.ts";
import { TZ_USER, herNow, type HerNow } from "./clock.ts";

export interface PromptContext {
  char: CharacterDef;
  world?: WorldDef;
  now: HerNow; // 她那边的时间
  presence: PresenceState;
  state: CharacterRuntimeState;
  nightWindow: boolean; // 23:00–00:30 深夜窗口
  unread: string[]; // 未读.md 的最近主动消息（去重用）
  summary?: string; // compaction 摘要
  maxLines: number; // 本次条数上限（深夜放宽到 5）
  quotedText?: string; // 用户引用的某条消息
  recalledHint?: string; // 用户撤回了消息的事件提示
  moodHint: string; // 情绪描述
  allowSendImage?: boolean; // 多模态开启：她可回发图
  recentSaid?: string[]; // 最近 5 条真实输出（去重）
  sisterLine?: string; // 姐姐今天：…（非诗梦角色注入）
}

// 硬约束四条（6.2），给正例不给禁令
const FORMAT_BLOCK = `像微信里连发几条那样，每条占一行：

关东煮又上架了。
萝卜一大块四百多。
贵死了。反正不买。

每条一行，不用列表符号。每条不超过30字。一次${"{maxLines}"}条以内。一句话里不塞多个短句——想发两个短句就分两条发。`;

export function assemblePrompt(ctx: PromptContext): string {
  const { char, world } = ctx;
  const layers: { name: string; content: string; compressible?: boolean }[] = [];

  // —— 当下状态块（置顶；每次调用实时重算，不许缓存）——
  // 两个时间都标归属；她在哪、今天什么日程给明确结论（含"没打工"这类否定）；
  // 去重条目=最近 5 条真实输出。
  const hisNow = herNow(TZ_USER, ctx.now.ms);
  const wwork = weekendWorkFor(char.id);
  const p = presence(ctx.now, wwork);
  const plan = todayPlan(ctx.now, wwork);
  const nowLine = p === "sleeping" ? "在寮，睡了。" : p === "class" ? "在学校，上课。" : p === "work" ? "在日生下神社，打工。" : plan.nowLine;
  const wk = "日一二三四五六";
  const state: string[] = [];
  state.push(`她那边：${ctx.now.dateStr}（周${wk[ctx.now.weekday]}）${ctx.now.timeStr}（东京）`);
  state.push(`他那边：${hisNow.dateStr}（周${wk[hisNow.weekday]}）${hisNow.timeStr}（比她慢一小时）`);
  state.push(`她现在：${nowLine}`);
  state.push(`她今天：${plan.todayLine}`);
  if (ctx.sisterLine) state.push(ctx.sisterLine);
  if (ctx.recentSaid?.length) {
    state.push('以上是系统状态，按它校准你的处境与时间感，但**不要在消息里复述这些元信息**（时区、分钟数、日程结论都不要直接说出口）。');
    state.push(`她最近说过（别再重复这些内容）：`);
    for (const s of ctx.recentSaid) state.push(`- ${s}`);
  }

  const push = (name: string, content?: string, compressible = false) => {
    if (content && content.trim()) layers.push({ name, content: content.trim(), compressible });
  };

  // 置顶
  layers.push({ name: "当下状态", content: state.join("\n") });

  // —— 静态层：角色文件 ——

  push("关系", char.files["关系"]);
  push("SOUL", char.files["SOUL"]);
  push("此刻", char.files["此刻"]);
  push("日程", char.files["日程"]);
  // —— 世界层（多角色共享）——
  if (world) {
    push("空间", world.files["空间"] ?? world.files["空间_共通"]);
    push("日本用语", world.files["日本用语"]);
    push("生活名词", world.files["生活名词"], true);
  }
  // —— 故事层：世界共通线（中性） + 角色私人线（manifest 决定加载谁） ——
  push("原作线_共通", world?.files["原作线_共通"], true);
  push("故事线", char.files["故事线"], true);
  push("TIMELINE", char.files["TIMELINE"], true);
  push("USER", char.files["USER"]);
  push("日常", char.files["日常"], true);
  push("MEMORY", char.files["MEMORY"], true);

  // —— 运行时层 ——
  if (ctx.summary) push("旧会话摘要", ctx.summary, true);
  if (ctx.unread.length > 0) {
    push("我最近说过的（别重复）", ctx.unread.slice(-5).join("\n"));
  }

  // —— 动态状态摘要（6.12：他说的话对她的影响）——
  const stateLines: string[] = [];
  stateLines.push(`心情基准：${ctx.moodHint}。`);
  if (ctx.nightWindow) stateLines.push("现在是深夜，我有点困，防线比白天松，话可以比平时多一点、软一点。");
  if (ctx.state.highPressure) stateLines.push("最近是高压时段（考试周/活动期），我更忙、更累。");
  if (ctx.state.lastInteraction > 0) {
    const hours = Math.floor((ctx.now.ms - ctx.state.lastInteraction) / 3_600_000);
    if (hours >= 1) stateLines.push(`距离我们上次说话过了大概 ${hours} 小时。`);
  }
  if (ctx.recalledHint) stateLines.push(ctx.recalledHint);
  if (ctx.quotedText) stateLines.push(`他引用了你之前的一条消息：「${ctx.quotedText.slice(0, 60)}」——回复要接住这条被引用的。`);
  push("此刻状态", stateLines.join("\n"));

  // —— 输出格式约束（最后，权重最高）——
  let formatBlock =
    FORMAT_BLOCK.replace("{maxLines}", String(ctx.maxLines)) +
    `\n要撤回某句话时，单独发一行：[[RECALL]] 原句` +
    `\n要沉默/不想接话时，只输出：（不说话）`;
  if (ctx.allowSendImage) {
    formatBlock += `\n要把他发过的某张图回发给他时，单独发一行：[[IMG:图的文件名]]（只能用他发过的图）`;
  }
  push("输出格式", formatBlock);

  // —— 预算控制（GOAL 6.11）：超预算按固定砍序从尾部砍——MEMORY/故事线先，核心人格层永不砍 ——
  const budget = 22_000; // 字符（≈16k token 预算下、扣除历史与输出后的 prompt 上限）
  const CUT_ORDER = [
    "MEMORY", "TIMELINE", "故事线", "USER", "生活名词", "原作线_共通",
    "日本用语", "空间", "日程", "旧会话摘要",
  ];
  let total = layers.reduce((s, l) => s + l.content.length, 0);
  if (total > budget) {
    for (const name of CUT_ORDER) {
      if (total <= budget) break;
      const l = layers.find((x) => x.name === name && x.content.length > 0);
      if (!l) continue;
      const excess = total - budget;
      const cut = Math.min(l.content.length, excess);
      l.content = l.content.slice(0, Math.max(0, l.content.length - cut));
      total -= cut;
    }
  }

  return layers.map((l) => `━━━ ${l.name} ━━━\n${l.content}`).join("\n\n");
}

export function moodHintOf(moodDelta: number): string {
  if (moodDelta <= -2) return "这几天心里不太舒服，话更少，更容易烦";
  if (moodDelta === -1) return "有点低落";
  if (moodDelta === 0) return "平常";
  if (moodDelta === 1) return "还不错";
  return "这几天心情挺好，话稍微多一点";
}
