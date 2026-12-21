// dreamchat 运行时核心类型。宿主无关：Node 服务和未来的 Tauri 都用这一套。

export interface LLMConfig {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  contextK: number; // 上下文预算，k 为单位
  multimodal: boolean;
}

export interface ChatMessage {
  id: string;
  charId: string;
  role: "user" | "assistant";
  text: string;
  ts: number; // 展示/送达时间戳（补发消息用历史时间）
  kind: "normal" | "recallHint"; // recallHint = "xx撤回了一条消息" 的占位
  recalledContent?: string; // 被撤回的原文（只进日志/记忆，不进 UI）
  quoteOf?: string; // 引用的消息 id
  delivered?: boolean; // Outbox 延迟消息：预定时间未到则为 false
  fromCatchup?: boolean; // 离线补发生成
  imageId?: string; // 图片文件名（sessions/<char>/images/ 下），无则纯文本
}

export type PresenceState = "sleeping" | "class" | "work" | "free";

export type RelationTier = "疏远" | "普通" | "靠近" | "亲密";

export interface TierParams {
  coeff: number; // 主动几率系数
  maxSilentDays: number; // 可连续不主动天数
  dailyCap: number; // 每日主动上限
}

// 用户撤回的记录：只留元信息，**不留原文**。
// 技术设计 4.9：用户撤回的消息原文只有用户，生成任何角色上下文时硬过滤。
export interface RecalledRecord {
  ts: number; // 撤回时间
  messageId: string; // 被撤回的消息 id
  length: number; // 原文字数（只用于"她记得大概多长"，不含内容）
}

export interface CharacterRuntimeState {
  moodDelta: number; // -2..+2，每天向 0 回归 1
  lastInteraction: number; // 上次双向交互时间
  lastUserMessage: number;
  lastAssistantMessage: number;
  lastProactiveDay: string; // yyyy-mm-dd（她那边）
  proactiveCountToday: number;
  lastRunEnd: number; // 上次应用运行截止
  highPressure: boolean; // 高压时段（考试周等）
  recalledByUser: RecalledRecord[]; // 用户撤回记录（不含原文）
  rolledWindows?: string[]; // 今天已掷过的主动窗口 key（dateStr#minutes）
  pendingUserFlag?: boolean; // 重启恢复：有用户消息待回
  pendingDueMs?: number; // 重启恢复：待回队列预定时间
  lastMemoryRun?: number; // 上次记忆提取时间（持久化：重启不触发）
  memoryUpToTs?: number; // 已提取水位：此时间戳之前的消息不再提取
}

export interface CharManifest {
  world: string;
  private: string[];
  worldFiles: string[];
}

export interface CharacterDef {
  id: string; // 目录名
  name: string; // 昵称（IDENTITY 第一行提取，取不到就用 id）
  dir: string;
  files: Record<string, string>; // 文件名 -> 内容（manifest 白名单内）
  tier: RelationTier; // 关系.md 解析
  timezone: string; // IANA，默认 Asia/Tokyo
  manifest?: CharManifest; // 显式隔离声明
}

export interface WorldDef {
  id: string;
  dir: string;
  files: Record<string, string>;
}

export interface MomentsPost {
  id: string;
  charId: string;
  text: string;
  ts: number; // 她时区的时间戳（展示用她那边）
  liked: boolean;
  comments: { id: string; from: "user" | "char"; text: string; ts: number }[];
}

// —— 前后端 SSE 事件协议 ——

export type PushEvent =
  | { type: "message"; charId: string; message: ChatMessage }
  | { type: "typing"; charId: string; on: boolean }
  | { type: "recall"; charId: string; messageId: string } // 她撤回：前端把该消息换成占位
  | { type: "moments"; post: MomentsPost }
  | { type: "refresh" }; // 前端整体刷新（配置变更等）
