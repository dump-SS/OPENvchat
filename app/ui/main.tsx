import React, { useEffect, useRef, useState, useCallback } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

// Tauri 壳标记：浅色主题下窗体透明，让亚克力透出壁纸
if ((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
  document.documentElement.classList.add("tauri");
}

// ———— 类型（与 runtime/types.ts 对齐的最小集） ————

interface ChatMessage {
  id: string;
  charId: string;
  role: "user" | "assistant";
  text: string;
  ts: number;
  kind: "normal" | "recallHint";
  quoteOf?: string;
  fromCatchup?: boolean;
  imageId?: string;
}

interface CharInfo {
  id: string;
  name: string;
  tier: string;
  lastMessage: { text: string; ts: number; role: string } | null;
  lastAssistantTs: number;
  signature: string;
}

interface MomentsPost {
  id: string;
  charId: string;
  text: string;
  ts: number;
  liked: boolean;
  comments: { id: string; from: "user" | "char"; text: string; ts: number }[];
}

// ———— 音效：WebAudio 合成（无音频文件；等效 wav，记简报） ————

let audioCtx: AudioContext | null = null;
function tone(freqs: number[], dur = 0.15, gain = 0.08, delay = 0) {
  try {
    audioCtx = audioCtx ?? new AudioContext();
    const t0 = audioCtx.currentTime + delay;
    for (const f of freqs) {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = f;
      o.type = "sine";
      g.gain.setValueAtTime(gain, t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0);
      o.stop(t0 + dur);
    }
  } catch {
    // 音频失败静默
  }
}
const ding = () => tone([1318, 988], 0.5, 0.1); // 她来消息"叮"
const pop = () => tone([880], 0.08, 0.05); // 发送音

// ———— 系统通知：Tauri 插件（窗口）或 Web Notification（浏览器）。返回状态字符串供设置页显示 ————

async function notify(title: string, body: string): Promise<string> {
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (w.__TAURI_INTERNALS__) {
      const mod = await import("@tauri-apps/plugin-notification");
      let granted = await mod.isPermissionGranted();
      if (!granted) granted = (await mod.requestPermission()) === "granted";
      if (!granted) return "Tauri 通知权限未授予";
      mod.sendNotification({ title, body });
      return "已发送（Tauri 系统通知）";
    } else if ("Notification" in window) {
      if (Notification.permission === "default") await Notification.requestPermission();
      if (Notification.permission !== "granted") return `浏览器通知权限：${Notification.permission}`;
      const n = new Notification(title, { body });
      n.onclick = () => window.focus();
      return "已发送（浏览器通知）";
    }
    return "此环境不支持通知";
  } catch (e) {
    return "通知失败：" + (e instanceof Error ? e.message : String(e));
  }
}

// ———— 时间戳规则（6.5 + 微信分级）：同日>5分钟 HH:mm；昨天/星期X/日期 + HH:mm；用户时区 ————

const WEEK_CN = ["日", "一", "二", "三", "四", "五", "六"];
function fmtHM(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}
function dayDiff(a: number, b: number): number {
  const x = new Date(a);
  x.setHours(0, 0, 0, 0);
  const y = new Date(b);
  y.setHours(0, 0, 0, 0);
  return Math.round((y.getTime() - x.getTime()) / 86_400_000);
}
function showTime(prev: ChatMessage | undefined, cur: ChatMessage): string | null {
  const d = new Date(cur.ts);
  const hm = fmtHM(cur.ts);
  if (!prev) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  if (!sameDay(prev.ts, cur.ts)) {
    const diff = dayDiff(prev.ts, cur.ts);
    if (diff === 1) return `昨天 ${hm}`;
    if (diff < 7) return `星期${WEEK_CN[d.getDay()]} ${hm}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }
  if (cur.ts - prev.ts > 5 * 60_000) return hm;
  return null;
}

// ———— 主题：跟随系统/浅色/深色（localStorage 持久化） ————

type Appearance = "system" | "light" | "dark";
type FontScale = "small" | "standard" | "large";
const FONT_ZOOM: Record<FontScale, number> = { small: 0.9, standard: 1, large: 1.15 };

function applyAppearance(a: Appearance): void {
  const dark = a === "dark" || (a === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  syncNativeTheme(dark);
}

// 通知 Rust 侧设置 DWM 亮暗标记：acrylic 降级色跟随应用主题
function syncNativeTheme(dark: boolean): void {
  document.title = dark ? "dc:1" : "dc:0";
  // emit 事件给 Rust 监听（core:event:allow-emit 已随 core:default 授权），同步 DWM 亮暗标记
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (!w.__TAURI_INTERNALS__) return;
    void import("@tauri-apps/api/event")
      .then((m) => m.emit("dc-theme", dark))
      .catch(() => {});
  } catch {
    // ignore
  }
}

// ———— 主应用 ————

type View = "chat" | "moments";

export default function App() {
  const [view, setView] = useState<View>("chat");
  const [chars, setChars] = useState<CharInfo[]>([]);
  const [active, setActive] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typing, setTyping] = useState(false);
  const [moments, setMoments] = useState<MomentsPost[]>([]);
  const [configured, setConfigured] = useState(true);
  const [multimodal, setMultimodal] = useState(false);
  const [recallIds, setRecallIds] = useState<Set<string>>(new Set());
  const [appearance, setAppearance] = useState<Appearance>(() => (localStorage.getItem("appearance") as Appearance) || "system");
  const [fontScale, setFontScale] = useState<FontScale>(() => (localStorage.getItem("fontScale") as FontScale) || "standard");
  const [unread, setUnread] = useState<Set<string>>(new Set());
  const [momentsDot, setMomentsDot] = useState(false);
  const [momentsView, setMomentsView] = useState<"feed" | "me">("feed");
  const [meCharId, setMeCharId] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [railMenu, setRailMenu] = useState(false);
  const [profileId, setProfileId] = useState("");
  const [panelW, setPanelW] = useState(() => Number(localStorage.getItem("panelW")) || 240);
  const [pinned, setPinned] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("pinned") || "{}"));
  const [muted, setMuted] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem("muted") || "{}"));
  const resizing = useRef(false);
  const panelWRef = useRef(panelW);
  panelWRef.current = panelW;

  const togglePin = (id: string) =>
    setPinned((p) => {
      const n = { ...p, [id]: !p[id] };
      localStorage.setItem("pinned", JSON.stringify(n));
      return n;
    });
  const toggleMute = (id: string) =>
    setMuted((m) => {
      const n = { ...m, [id]: !m[id] };
      localStorage.setItem("muted", JSON.stringify(n));
      return n;
    });

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!resizing.current) return;
      setPanelW(Math.min(420, Math.max(200, e.clientX - 64)));
    };
    const up = () => {
      if (resizing.current) {
        resizing.current = false;
        localStorage.setItem("panelW", String(panelWRef.current));
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);

  useEffect(() => {
    applyAppearance(appearance);
    localStorage.setItem("appearance", appearance);
    if (appearance !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = () => applyAppearance("system");
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, [appearance]);

  useEffect(() => {
    localStorage.setItem("fontScale", fontScale);
  }, [fontScale]);

  const markRead = (id: string, ts?: number) => {
    const lastReadTs = ts ?? Date.now();
    localStorage.setItem("lastRead:" + id, String(lastReadTs));
    setUnread((prev) => {
      if (!prev.has(id)) return prev;
      const n = new Set(prev);
      n.delete(id);
      return n;
    });
  };

  // 会话列表条目的实时更新（她来消息时预览/时间/未读跟着动）
  const bumpChar = (charId: string, msg: ChatMessage) => {
    setChars((prev) =>
      prev.map((c) =>
        c.id === charId
          ? {
              ...c,
              lastMessage: { text: msg.imageId ? "[图片]" : msg.text, ts: msg.ts, role: msg.role },
              lastAssistantTs: msg.role === "assistant" ? Math.max(c.lastAssistantTs, msg.ts) : c.lastAssistantTs,
            }
          : c,
      ),
    );
  };

  useEffect(() => {
    fetch("/api/state")
      .then((r) => r.json())
      .then((s) => {
        setChars(s.chars ?? []);
        setMessages(s.messages ?? []);
        if (s.chars?.length) {
          setActive(s.chars[0].id);
          // 首屏自动打开第一个会话并清其未读
          localStorage.setItem("lastRead:" + s.chars[0].id, String(s.chars[0].lastAssistantTs || Date.now()));
        }
        setMoments(s.moments ?? []);
        setConfigured(Boolean(s.configured));
        setMultimodal(Boolean(s.multimodal));
        // 初始化未读：最后一条她的消息晚于本地已读水位
        const u = new Set<string>();
        for (const c of s.chars ?? []) {
          const read = Number(localStorage.getItem("lastRead:" + c.id) || 0);
          if (c.lastAssistantTs > read) u.add(c.id);
        }
        if (s.chars?.length) u.delete(s.chars[0].id);
        setUnread(u);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onmessage = (ev) => {
      try {
        const e = JSON.parse(ev.data);
        if (e.type === "message") {
          if (e.message.charId === active) {
            setMessages((m) => [...m, e.message]);
            if (e.message.role === "assistant" && e.message.kind === "normal") {
              ding();
              bumpChar(e.message.charId, e.message);
              if (document.hasFocus()) {
                markRead(e.message.charId, e.message.ts);
              } else {
                const c = chars.find((x) => x.id === e.message.charId);
                if (!muted[e.message.charId]) void notify(c?.name ?? "灯花", e.message.imageId ? "[图片]" : e.message.text);
                setUnread((prev) => new Set(prev).add(e.message.charId));
              }
            }
          } else if (e.message.role === "assistant" && e.message.kind === "normal") {
            // 非当前会话：预览+未读
            bumpChar(e.message.charId, e.message);
            setUnread((prev) => new Set(prev).add(e.message.charId));
            const c = chars.find((x) => x.id === e.message.charId);
            if (!muted[e.message.charId]) void notify(c?.name ?? "微信", e.message.imageId ? "[图片]" : e.message.text);
          }
        } else if (e.type === "typing") {
          if (e.charId === active) setTyping(e.on);
        } else if (e.type === "recall") {
          if (e.charId === active) {
            setRecallIds((s) => new Set(s).add(e.messageId));
          }
        } else if (e.type === "moments") {
          setMoments((m) => [...m, e.post]);
          ding();
          setMomentsDot(true);
          if (!document.hasFocus()) {
            const c = chars.find((x) => x.id === e.post.charId);
            void notify(`${c?.name ?? e.post.charId}的朋友圈`, e.post.text.split("\n")[0].slice(0, 40));
          }
        } else if (e.type === "refresh") {
          location.reload();
        }
      } catch {
        // ignore
      }
    };
    return () => es.close();
  }, [active, chars, muted]);

  const switchChar = (id: string) => {
    setActive(id);
    setTyping(false);
    const c = chars.find((x) => x.id === id);
    markRead(id, c?.lastAssistantTs);
    fetch(`/api/messages?char=${encodeURIComponent(id)}`)
      .then((r) => r.json())
      .then((s) => setMessages(s.messages ?? []))
      .catch(() => {});
  };

  const previewOf = (c: CharInfo): string => {
    if (!c.lastMessage) return "（还没有消息）";
    return c.lastMessage.text.length > 24 ? c.lastMessage.text.slice(0, 24) + "…" : c.lastMessage.text;
  };

  const listTime = (ts: number): string => {
    const d = new Date(ts);
    const diff = dayDiff(Date.now(), ts);
    if (diff === 0) return fmtHM(ts);
    if (diff === 1) return "昨天";
    if (diff < 7) return `星期${WEEK_CN[d.getDay()]}`;
    return `${d.getMonth() + 1}/${d.getDate()}`;
  };

  const sortedChars = [...chars].sort((a, b) => Number(!!pinned[b.id]) - Number(!!pinned[a.id]));

  return (
    <div className="app">
      <TitleBar />
      <div className="body-row">
        <nav className="sidebar">
          <div className="avatar rail-avatar" title="我">
            我
          </div>
          <div className={`rail-item ${view === "chat" ? "active" : ""}`} onClick={() => setView("chat")} title="聊天">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H9.2L5 20.4c-.6.5-1.5 0-1.5-.7z" />
            </svg>
          </div>
          <div
            className={`rail-item ${view === "moments" ? "active" : ""}`}
            onClick={() => {
              setView("moments");
              setMomentsView("feed");
              setMomentsDot(false);
            }}
            title="朋友圈"
          >
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M15.8 8.2l-2.1 5.5-5.5 2.1 2.1-5.5z" />
            </svg>
            {momentsDot && <span className="rail-dot" />}
          </div>
          <div className="spacer" />
          <div className="rail-item" onClick={() => setRailMenu((v) => !v)} title="菜单">
            {ICO.hamburger}
          </div>
          {railMenu && (
            <>
              <div className="pop-overlay" onMouseDown={() => setRailMenu(false)} />
              <div className="rail-popup">
                <div
                  className="rail-popup-item"
                  onClick={() => {
                    setRailMenu(false);
                    setShowSettings(true);
                  }}
                >
                  设置
                </div>
              </div>
            </>
          )}
        </nav>
        <div className="content-card">
          {view === "chat" && (
          <aside className="session-panel" style={{ width: panelW }}>
            <div className="session-top">
              <input placeholder="搜索" readOnly />
              <span className="plus">+</span>
            </div>
            <div className="session-list">
              {sortedChars.map((c) => (
                <div key={c.id} className={`session-item ${active === c.id ? "active" : ""}`} onClick={() => switchChar(c.id)} title={c.id}>
                  <div
                    className="avatar"
                    onClick={(e) => {
                      e.stopPropagation();
                      setProfileId(c.id);
                    }}
                    title="查看资料"
                  >
                    {c.name.slice(0, 1)}
                    {unread.has(c.id) && <span className="unread-badge" />}
                  </div>
                  <div className="session-mid">
                    <div className="session-name">{c.name}</div>
                    <div className="session-preview">{previewOf(c)}</div>
                  </div>
                  <div className="session-time">
                    {muted[c.id] && (
                      <span className="mute-bell" title="消息免打扰">
                        {ICO.bellOff}
                      </span>
                    )}
                    {c.lastMessage ? listTime(c.lastMessage.ts) : ""}
                  </div>
                </div>
              ))}
            </div>
            <div className="panel-resize" onMouseDown={(e) => { e.preventDefault(); resizing.current = true; }} />
          </aside>
        )}
        {view === "moments" && <DiscoverPanel width={panelW} dot={momentsDot} onResizeStart={() => { resizing.current = true; }} />}
        <main className="main" style={{ zoom: FONT_ZOOM[fontScale] }}>
          {view === "chat" && active && (
            <ChatView
              char={chars.find((c) => c.id === active)!}
              messages={messages}
              typing={typing}
              recallIds={recallIds}
              multimodal={multimodal}
              pinned={!!pinned[active]}
              muted={!!muted[active]}
              onTogglePin={() => togglePin(active)}
              onToggleMute={() => toggleMute(active)}
              onOpenProfile={() => setProfileId(active)}
              onSend={(text, quoteOf) => {
                pop();
                fetch("/api/chat", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ char: active, text, quoteOf }),
                }).catch(() => {});
              }}
              onRecall={(id) => {
                fetch("/api/recall", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ char: active, messageId: id }),
                })
                  .then((r) => r.json())
                  .then((s) => {
                    if (s.ok) setRecallIds((prevSet) => new Set(prevSet).add(id));
                  })
                  .catch(() => {});
              }}
            />
          )}
          {view === "chat" && !active && <Empty text="没有角色：characters/ 下没有合格目录" />}
          {view === "moments" &&
            (momentsView === "feed" ? (
              <MomentsFeed
                posts={moments}
                onOpenMe={(id) => {
                  setMeCharId(id);
                  setMomentsView("me");
                }}
              />
            ) : (
              <MomentsPersonal
                char={chars.find((c) => c.id === meCharId) ?? chars[0]}
                posts={moments}
                onBack={() => setMomentsView("feed")}
              />
            ))}
        </main>
        </div>
      </div>
      {profileId && (
        <ProfileCard
          char={chars.find((c) => c.id === profileId)!}
          moments={moments}
          onClose={() => setProfileId("")}
          onMessage={() => {
            setProfileId("");
            setView("chat");
            switchChar(profileId);
          }}
          onOpenMoments={(id) => {
            setProfileId("");
            setMeCharId(id);
            setMomentsView("me");
            setView("moments");
          }}
        />
      )}
      {showSettings && (
        <SettingsModal
          appearance={appearance}
          onAppearance={setAppearance}
          fontScale={fontScale}
          onFontScale={setFontScale}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

// ———— 聊天视图 ————

function ChatView(props: {
  char: CharInfo;
  messages: ChatMessage[];
  typing: boolean;
  recallIds: Set<string>;
  multimodal: boolean;
  pinned: boolean;
  muted: boolean;
  onTogglePin: () => void;
  onToggleMute: () => void;
  onOpenProfile: () => void;
  onSend: (text: string, quoteOf?: string) => void;
  onRecall: (id: string) => void;
}) {
  const { char, messages, typing, recallIds, multimodal, pinned, muted, onTogglePin, onToggleMute, onOpenProfile, onSend, onRecall } = props;
  const [input, setInput] = useState("");
  const [quote, setQuote] = useState<ChatMessage | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; msg: ChatMessage } | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 瞬时跳底（微信行为）；再补一帧，兜底图片加载后的高度变化
    bottomRef.current?.scrollIntoView();
    const t = setTimeout(() => bottomRef.current?.scrollIntoView(), 250);
    return () => clearTimeout(t);
  }, [messages.length, typing]);

  // 聊天信息抽屉：点击抽屉与 ··· 钮以外任意位置关闭
  useEffect(() => {
    if (!showInfo) return;
    const fn = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".info-drawer") || t.closest(".chat-header-tools")) return;
      setShowInfo(false);
    };
    document.addEventListener("mousedown", fn);
    return () => document.removeEventListener("mousedown", fn);
  }, [showInfo]);

  const send = () => {
    const t = input.trim();
    if (!t) return;
    onSend(t, quote?.id);
    setInput("");
    setQuote(null);
  };

  // 发图（6.14）：多模态关闭时按钮禁用
  const sendImage = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      pop();
      fetch("/api/image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ char: char.id, dataUrl: reader.result }),
      })
        .then((r) => r.json())
        .then((s) => {
          if (s.imageId) {
            return fetch("/api/chat", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ char: char.id, text: "", imageId: s.imageId }),
            });
          }
          return null;
        })
        .catch(() => {});
    };
    reader.readAsDataURL(file);
  };

  const visible = messages.filter((m) => m.charId === char.id && !(m.kind === "recallHint" && m.role === "user"));

  return (
    <div className="chat" onClick={() => setMenu(null)}>
      <header className="chat-header">
        <span className="chat-title">{char.name}</span>
        <div className="chat-header-tools">
          <span title="聊天信息" onClick={() => setShowInfo((v) => !v)}>
            ···
          </span>
        </div>
      </header>
      {showInfo && (
        <div className="info-drawer">
          <div className="info-top">
            <div className="avatar" onClick={onOpenProfile}>
              {char.name.slice(0, 1)}
            </div>
            <div className="info-name">{char.name}</div>
          </div>
          <div className="info-rows">
            <div className="setting-row">
              <div className="label">置顶聊天</div>
              <input type="checkbox" className="wx-switch" checked={pinned} onChange={onTogglePin} />
            </div>
            <div className="setting-row">
              <div className="label">消息免打扰</div>
              <input type="checkbox" className="wx-switch" checked={muted} onChange={onToggleMute} />
            </div>
          </div>
        </div>
      )}
      <div className="messages">
        {visible.map((m, i) => {
          const t = showTime(i > 0 ? visible[i - 1] : undefined, m);
          const recalled = recallIds.has(m.id);
          if (m.kind === "recallHint" || recalled) {
            const label = recalled ? "你撤回了一条消息" : m.text;
            return (
              <div key={m.id}>
                {t && <TimeChip text={t} />}
                <div className="sys-hint">{label}</div>
              </div>
            );
          }
          const quoted = m.quoteOf ? visible.find((x) => x.id === m.quoteOf) : undefined;
          return (
            <div key={m.id}>
              {t && <TimeChip text={t} />}
              <div className={`row ${m.role === "user" ? "right" : "left"}`}>
                <div className="avatar sm" onClick={onOpenProfile} title="查看资料">
                  {m.role === "user" ? "我" : char.name.slice(0, 1)}
                </div>
                <div className="msg-col">
                  <div
                    className={`bubble ${m.imageId && !m.text ? "img-only" : ""}`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, msg: m });
                    }}
                  >
                    {m.imageId && (
                      <img
                        className="bubble-img"
                        src={`/api/media/${encodeURIComponent(m.charId)}/${encodeURIComponent(m.imageId)}`}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    {m.text}
                  </div>
                  {quoted && (
                    <div className="quote-ref">
                      {quoted.role === "user" ? "我" : char.name}：{quoted.text.slice(0, 40)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {typing && (
          <div className="row left">
            <div className="avatar sm">{char.name.slice(0, 1)}</div>
            <div className="bubble typing-bubble">
              <span className="dot" />
              <span className="dot" />
              <span className="dot" />
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      <footer className="input-area" style={{ position: "relative" }}>
        {showEmoji && (
          <>
            <div className="pop-overlay" onMouseDown={() => setShowEmoji(false)} />
            <EmojiPanel
              onPick={(e) => {
                setInput((v) => v + e);
              }}
              onClose={() => setShowEmoji(false)}
            />
          </>
        )}
        <textarea
          className="input-row"
          value={input}
          placeholder="说点什么…"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {quote && (
          <div className="quote-strip">
            <div className="quote-ref">
              {quote.role === "user" ? "我" : char.name}：{quote.text.slice(0, 40)}
            </div>
            <button className="quote-x" onClick={() => setQuote(null)} title="取消引用">
              <svg viewBox="0 0 24 24" width="9" height="9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M5 5l14 14M19 5L5 19" />
              </svg>
            </button>
          </div>
        )}
        <div className="input-toolbar">
          <button
            className={`img-btn ${showEmoji ? "on" : ""}`}
            title="表情"
            onClick={() => setShowEmoji((v) => !v)}
          >
            {ICO.smile}
          </button>
          <button
            className="img-btn"
            disabled={!multimodal}
            title={multimodal ? "发图片" : "当前模型未开启多模态（设置页可开）"}
            onClick={() => fileRef.current?.click()}
          >
            {ICO.image}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) sendImage(f);
              e.target.value = "";
            }}
          />
          <div className="toolbar-spacer" />
          <button className={`send-btn ${input.trim() ? "active" : ""}`} onClick={send}>
            发送
          </button>
        </div>
      </footer>
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y - 60 }}>
          <div
            className="ctx-item"
            onClick={() => {
              setQuote(menu.msg);
              setMenu(null);
            }}
          >
            <span className="ctx-ico">{ICO.quoteIco}</span>引用
          </div>
          {menu.msg.role === "user" && (
            <div
              className="ctx-item danger"
              onClick={() => {
                onRecall(menu.msg.id);
                setMenu(null);
              }}
            >
              <span className="ctx-ico">{ICO.trash}</span>撤回
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TimeChip({ text }: { text: string }) {
  return <div className="time-chip">{text}</div>;
}

// ———— 表情面板 ————

const EMOJIS =
  "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 🥲 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾 🙈 🙉 🙊 💋 💌 💘 💝 💖 💗 💓 💞 💕 💟 ❣️ 💔 ❤️ 🧡 💛 💚 💙 💜 🤎 🖤 💯 💢 💥 💫 💦 💨 🕳️ 🎉 🎊 🎁 🎈 🎂 🍰 🍵 ☕ 🍺 🍻 🍜 🍚 🍞 🍙 🔥 ⭐ 🌟 ✨ ⚡ 🌈 ☀️ 🌙 ⛄ ❄️ 🌸 🌹 🌻 🌿 🍀 🌵 🌲 🐶 🐱 🐭 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🐔 🐧 🐦 🦆 🦉 🦄 🐝 🦋 🐢 🐙 🐬 🐳 🐟 👋 👍 👎 👌 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👏 🙌 🤝 🙏 💪 🦾 ✍️ 💅 👀 🧠 🦷 👅 👄 🎭 🎨 🎬 🎤 🎧 🎸 🎹 🥁 🎮 🕹️ 🎲 ♟️ 🎯 🎳 🎰 🧩 🚗 🚕 🚌 🚲 ✈️ 🚀 🛸 🚁 ⛵ 🚉 🏠 🏢 🏯 🗼 🗻 🎑 ⛩️ 🏮 🏖️ 🗾";

function EmojiPanel(props: { onPick: (e: string) => void; onClose: () => void }) {
  const { onPick, onClose } = props;
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("emojiRecent") || "[]");
    } catch {
      return [];
    }
  });
  const [hover, setHover] = useState<{ e: string; x: number; y: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const all = EMOJIS.split(" ").filter(Boolean);

  const pick = (e: string) => {
    onPick(e);
    const r = [e, ...recent.filter((x) => x !== e)].slice(0, 24);
    setRecent(r);
    localStorage.setItem("emojiRecent", JSON.stringify(r));
  };

  // 预览气泡跟随表情单元格：在其正上方（首行则下方），水平夹在面板内
  const onEnter = (e: string, el: HTMLElement) => {
    const pr = panelRef.current?.getBoundingClientRect();
    if (!pr) return;
    const r = el.getBoundingClientRect();
    const x = Math.max(6, Math.min(r.left - pr.left + r.width / 2 - 42, pr.width - 90));
    const y = r.top - pr.top < 100 ? r.bottom - pr.top + 6 : r.top - pr.top - 90;
    setHover({ e, x, y });
  };

  const cell = (e: string, i: number) => (
    <button
      key={`${e}-${i}`}
      className="emoji-cell"
      onMouseEnter={(ev) => onEnter(e, ev.currentTarget)}
      onMouseLeave={() => setHover(null)}
      onClick={() => pick(e)}
    >
      {e}
    </button>
  );

  return (
    <>
      <div className="pop-overlay" onMouseDown={onClose} />
      <div className="emoji-panel" ref={panelRef}>
        {hover && (
          <div className="emoji-preview" style={{ left: hover.x, top: hover.y }}>
            {hover.e}
          </div>
        )}
        <div className="emoji-scroll">
          {recent.length > 0 && (
            <>
              <div className="emoji-h">最近使用</div>
              <div className="emoji-grid">{recent.map(cell)}</div>
            </>
          )}
          <div className="emoji-h">所有表情</div>
          <div className="emoji-grid">{all.map(cell)}</div>
        </div>
      </div>
    </>
  );
}

// ———— 头像资料卡 ————

function ProfileCard(props: {
  char: CharInfo;
  moments: MomentsPost[];
  onClose: () => void;
  onMessage: () => void;
  onOpenMoments: (id: string) => void;
}) {
  const { char, moments, onClose, onMessage, onOpenMoments } = props;
  const mine = moments.filter((p) => p.charId === char.id).slice(-4).reverse();
  return (
    <div
      className="card-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="profile-card">
        <div className="pc-top">
          <div className="avatar pc-avatar">{char.name.slice(0, 1)}</div>
          <div className="pc-id">
            <div className="pc-name">{char.name}</div>
            <div className="pc-sub">地区：日本 · 日和山</div>
          </div>
        </div>
        <div className="pc-h">朋友资料</div>
        <div className="pc-row">
          <span className="pc-k">个性签名</span>
          <span className="pc-v">{char.signature || "……"}</span>
        </div>
        <div className="pc-h">朋友圈</div>
        {mine.length > 0 ? (
          <div className="pc-moments">
            {mine.map((p) => (
              <div
                key={p.id}
                className="pc-thumb"
                title={p.text.slice(0, 30)}
                onClick={() => onOpenMoments(char.id)}
              />
            ))}
          </div>
        ) : (
          <div className="pc-row">
            <span className="pc-v" style={{ color: "var(--text-2)" }}>
              她还没有发过动态
            </span>
          </div>
        )}
        <div className="pc-actions">
          <button className="pc-action" onClick={onMessage}>
            {ICO.commentB}
            <span>发消息</span>
          </button>
        </div>
      </div>
    </div>
  );
}

// ———— 朋友圈：发现面板 + 无卡片 feed + 个人页 ————

function herLocal(ts: number): Date {
  return new Date(ts + (9 * 60 + new Date(ts).getTimezoneOffset()) * 60_000);
}

function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`;
  const dd = dayDiff(ts, Date.now());
  if (dd === 1) return "昨天";
  if (dd < 7) return `星期${WEEK_CN[new Date(ts).getDay()]}`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

const ICO = {
  moments: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.6" />
      <path d="M15.2 8.8l-1.8 4.6-4.6 1.8 1.8-4.6z" />
    </svg>
  ),
  channels: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="5" width="17" height="14" rx="3" />
      <path d="M10.5 9.5l4.5 2.5-4.5 2.5z" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l4.5 4.5" />
    </svg>
  ),
  game: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M7 8h10a4.5 4.5 0 0 1 4.4 5.4c-.5 2.4-3.7 2.9-5.1.8L15.4 13H8.6l-.9 1.2c-1.4 2.1-4.6 1.6-5.1-.8A4.5 4.5 0 0 1 7 8z" />
      <path d="M8 10.5v2M7 11.5h2M15.5 11h.01M17.5 12.5h.01" />
    </svg>
  ),
  apps: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
      <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
      <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
    </svg>
  ),
  general: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M4 7.5h8M17 7.5h3M4 16.5h4M12.5 16.5h7.5" />
      <circle cx="14.5" cy="7.5" r="2" />
      <circle cx="10.5" cy="16.5" r="2" />
    </svg>
  ),
  bell: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.2 16v-5.2a5.8 5.8 0 0 1 11.6 0V16l1.7 2.4H4.5z" />
      <path d="M10.4 20.5a1.7 1.7 0 0 0 3.2 0" />
    </svg>
  ),
  bolt: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M13 3L5.5 13.5H11l-1 7.5L17.5 10.5H12z" />
    </svg>
  ),
  info: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 11.2v5" />
      <circle cx="12" cy="7.8" r="0.4" fill="currentColor" />
    </svg>
  ),
  image: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
      <circle cx="9" cy="10" r="1.7" />
      <path d="M4.5 17.5l4.5-4.5 3.5 3.5 3-3 4 4" />
    </svg>
  ),
  smile: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="12" cy="12" r="8.6" />
      <path d="M8.5 14s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8" />
      <circle cx="9" cy="9.8" r="0.5" fill="currentColor" />
      <circle cx="15" cy="9.8" r="0.5" fill="currentColor" />
    </svg>
  ),
  hamburger: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 6.5h16M4 12h16M4 17.5h16" />
    </svg>
  ),
  quoteIco: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
      <path d="M9.5 7C7 7 5 9 5 11.5S7 16 9.2 16c-.3 1.6-1.4 2.7-3 3.4l.8 1.6c3-1 5-3.6 5-7V9.8C12 8.2 11 7 9.5 7zm9 0C16 7 14 9 14 11.5S16 16 18.2 16c-.3 1.6-1.4 2.7-3 3.4l.8 1.6c3-1 5-3.6 5-7V9.8C21 8.2 20 7 18.5 7z" />
    </svg>
  ),
  trash: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 6.5h15M9.5 6V4.5h5V6M7 6.5l.8 13h8.4l.8-13" />
      <path d="M10 10v6M14 10v6" />
    </svg>
  ),
  heart: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M12 20s-7.5-4.6-9-9.3C2 7.6 4 5 6.8 5c2 0 3.6 1.2 4.4 2.9h1.6C13.6 6.2 15.2 5 17.2 5 20 5 22 7.6 21 10.7c-1.5 4.7-9 9.3-9 9.3z" />
    </svg>
  ),
  commentB: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H9.2L5 20.4c-.6.5-1.5 0-1.5-.7z" />
    </svg>
  ),
  refresh: (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 12a8 8 0 1 1-2.3-5.6" />
      <path d="M20 3.5V7h-3.5" />
    </svg>
  ),
  bellOff: (
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.2 16v-5.2a5.8 5.8 0 0 1 8.8-5M17.8 12.4V16l1.7 2.4H8" />
      <path d="M10.4 20.5a1.7 1.7 0 0 0 3.2 0M4 4l16 16" />
    </svg>
  ),
};

function DiscoverPanel(props: { width: number; dot: boolean; onResizeStart: () => void }) {
  const { width, dot, onResizeStart } = props;
  const items: { label: string; icon: React.ReactNode; color: string; active?: boolean }[] = [
    { label: "朋友圈", icon: ICO.moments, color: "#07c160", active: true },
    { label: "视频号", icon: ICO.channels, color: "#ff976a" },
    { label: "搜一搜", icon: ICO.search, color: "#fa5151" },
    { label: "游戏", icon: ICO.game, color: "#6467f0" },
    { label: "小程序", icon: ICO.apps, color: "#1485ee" },
  ];
  return (
    <aside className="session-panel discover-panel" style={{ width }}>
      <div className="discover-title">发现</div>
      {items.map((it) => (
        <div key={it.label} className={`discover-item ${it.active ? "active" : "disabled"}`}>
          <span className="d-ico" style={it.active ? undefined : { color: it.color }}>
            {it.icon}
          </span>
          <span className="d-label">{it.label}</span>
          {it.active && (
            <span className="d-badge">
              {dot && <i className="d-red" />}
              <span className="avatar avatar-xs">我</span>
            </span>
          )}
        </div>
      ))}
      <div className="panel-resize" onMouseDown={(e) => { e.preventDefault(); onResizeStart(); }} />
    </aside>
  );
}

function MomentsFeed(props: { posts: MomentsPost[]; onOpenMe: (charId: string) => void }) {
  const { posts, onOpenMe } = props;
  const [commentOf, setCommentOf] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [list, setList] = useState<MomentsPost[]>(posts);
  const commentBoxRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => setList(posts), [posts]);

  // 评论态下点击别处自动收起（评论框内部与赞/评弹层除外）
  useEffect(() => {
    if (!commentOf) return;
    const fn = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".feed-comment-box") || t.closest(".lc-pop")) return;
      setCommentOf(null);
    };
    document.addEventListener("mousedown", fn);
    return () => document.removeEventListener("mousedown", fn);
  }, [commentOf]);

  const refresh = () => {
    fetch("/api/state")
      .then((r) => r.json())
      .then((s) => setList(s.moments ?? []))
      .catch(() => {});
  };
  const act = (p: string, body: object) => {
    fetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(() => setTimeout(refresh, 300))
      .catch(() => {});
  };
  const sendComment = (id: string) => {
    if (!commentText.trim()) return;
    act("/api/moments/comment", { id, text: commentText.trim() });
    setCommentText("");
    setCommentOf(null);
  };

  return (
    <div className="moments">
      <header className="moments-header">
        <span>朋友圈</span>
        <button className="mh-icon" title="刷新" onClick={refresh}>
          {ICO.refresh}
        </button>
      </header>
      <div className="moments-feed">
        {list.length === 0 && <Empty text="还没有动态" />}
        {list
          .slice()
          .reverse()
          .map((p) => (
            <div className="feed-item" key={p.id}>
              <div className="avatar" onClick={() => onOpenMe(p.charId)}>
                {p.charId.slice(0, 1)}
              </div>
              <div className="feed-body">
                <div className="feed-name" onClick={() => onOpenMe(p.charId)}>
                  {p.charId}
                </div>
                <div className="feed-text">{p.text}</div>
                <div className="feed-img" />
                <div className="feed-meta">
                  <span className="feed-time">{relTime(p.ts)}</span>
                  <span className="feed-more-wrap">
                    {moreOpen === p.id && (
                      <>
                        <div className="pop-overlay" onMouseDown={() => setMoreOpen(null)} />
                        <div className="lc-pop">
                          <button
                            onClick={() => {
                              act("/api/moments/like", { id: p.id });
                              setMoreOpen(null);
                            }}
                          >
                            {ICO.heart}
                            {p.liked ? "取消" : "赞"}
                          </button>
                          <i className="lc-divider" />
                          <button
                            onClick={() => {
                              setCommentOf(commentOf === p.id ? null : p.id);
                              setMoreOpen(null);
                            }}
                          >
                            {ICO.commentB}
                            评论
                          </button>
                        </div>
                      </>
                    )}
                    <button className="feed-more" onClick={() => setMoreOpen(moreOpen === p.id ? null : p.id)}>
                      ··
                    </button>
                  </span>
                </div>
                {(p.liked || p.comments.length > 0 || commentOf === p.id) && (
                  <div className="feed-social">
                    {p.liked && (
                      <div className="feed-likes">
                        <span className="likes-heart">{ICO.heart}</span> 我
                      </div>
                    )}
                    {p.comments.map((c) => (
                      <div className="feed-comment" key={c.id}>
                        <b>{c.from === "user" ? "我" : p.charId}</b>：{c.text}
                      </div>
                    ))}
                    {commentOf === p.id && (
                      <div className="feed-comment-box" ref={commentBoxRef}>
                        <textarea
                          autoFocus
                          placeholder="评论"
                          value={commentText}
                          onChange={(e) => setCommentText(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              sendComment(p.id);
                            }
                          }}
                        />
                        <div className="fcb-actions">
                          <button className={`feed-send ${commentText.trim() ? "active" : ""}`} onClick={() => sendComment(p.id)}>
                            发送
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}

function MomentsPersonal(props: { char: CharInfo; posts: MomentsPost[]; onBack: () => void }) {
  const { char, posts, onBack } = props;
  const mine = posts.filter((p) => p.charId === char.id);
  const groups: { key: string; day: number; month: number; items: MomentsPost[] }[] = [];
  for (const p of mine) {
    const d = herLocal(p.ts);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { key, day: d.getDate(), month: d.getMonth() + 1, items: [] };
      groups.push(g);
    }
    g.items.push(p);
  }
  return (
    <div className="mypage">
      <div className="mypage-cover">
        <div className="mypage-cover-fade" />
        <div className="mypage-back" onClick={onBack}>
          ‹ 朋友圈
        </div>
        <div className="mypage-me">
          <span className="mypage-name">{char.name}</span>
          <div className="avatar mypage-avatar">{char.name.slice(0, 1)}</div>
        </div>
        {char.signature && <div className="mypage-sign">{char.signature}</div>}
      </div>
      <div className="mypage-timeline">
        {groups.length === 0 && <Empty text="她还没有发过动态" />}
        {groups.map((g) => (
          <div className="tl-group" key={g.key}>
            <div className="tl-date">
              <span className="tl-day">{g.day}</span>
              <span className="tl-month">{g.month}月</span>
            </div>
            <div className="tl-items">
              {g.items.map((p) => (
                <div className="tl-item" key={p.id}>
                  <div className="tl-img" />
                  <div className="tl-text">{p.text}</div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ———— 自定义标题栏（Tauri 窗口；浏览器隐藏窗口钮） ————

function TitleBar() {
  const [win, setWin] = useState<{ startDragging: () => void; toggleMaximize: () => void; minimize: () => void; close: () => void; setAlwaysOnTop: (b: boolean) => void } | null>(null);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (!w.__TAURI_INTERNALS__) return;
    void import("@tauri-apps/api/window").then((m) => setWin(m.getCurrentWindow() as never));
  }, []);

  return (
      <div
        className="titlebar"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest(".tb-btn")) return;
          void win?.startDragging();
        }}
        onDoubleClick={() => void win?.toggleMaximize()}
      >
        <div className="tb-spacer" />
      {win && (
        <div className="tb-btns">
          <button
            className={`tb-btn ${pinned ? "pinned" : ""}`}
            title={pinned ? "取消置顶" : "置顶窗口"}
            onClick={() => {
              const n = !pinned;
              setPinned(n);
              void win.setAlwaysOnTop(n);
            }}
          >
            <svg viewBox="0 0 24 24" width="15" height="15" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M9 4h6l-1 7 3 3H7l3-3z" />
              <path d="M12 14v6" />
            </svg>
          </button>
          <button className="tb-btn" title="最小化" onClick={() => void win.minimize()}>
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" strokeWidth="1.8"><path d="M5 12h14" /></svg>
          </button>
          <button className="tb-btn" title="最大化" onClick={() => void win.toggleMaximize()}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="5" y="5" width="14" height="14" rx="1.5" /></svg>
          </button>
          <button className="tb-btn tb-close" title="关闭" onClick={() => void win.close()}>
            <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
      )}
    </div>
  );
}

// ———— 设置弹窗（6.13 唯一出戏页面 + 微信设置形态） ————

type SettingsSection = "general" | "notif" | "llm" | "about";

function SettingsModal(props: {
  appearance: Appearance;
  onAppearance: (a: Appearance) => void;
  fontScale: FontScale;
  onFontScale: (f: FontScale) => void;
  onClose: () => void;
}) {
  const { appearance, onAppearance, fontScale, onFontScale, onClose } = props;
  const [section, setSection] = useState<SettingsSection>("general");
  const [cfg, setCfg] = useState({ baseUrl: "", apiKey: "", modelId: "", contextK: 16, multimodal: false, root: "" });
  const [test, setTest] = useState<string>("");
  const [testing, setTesting] = useState(false);
  const [notif, setNotif] = useState("");

  useEffect(() => {
    fetch("/api/config")
      .then((r) => r.json())
      .then(setCfg)
      .catch(() => {});
  }, []);

  const save = () => {
    fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    })
      .then((r) => r.json())
      .then((s) => {
        setCfg(s);
        setTest("已保存");
      })
      .catch(() => setTest("保存失败"));
  };

  const doTest = () => {
    setTesting(true);
    setTest("测试中…");
    fetch("/api/config/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    })
      .then((r) => r.json())
      .then((s) => setTest(s.ok ? `✓ ${s.message}` : `✗ ${s.message}`))
      .catch(() => setTest("✗ 网络错误"))
      .finally(() => setTesting(false));
  };

  const field = (label: string, key: keyof typeof cfg, ph: string, type = "text") => (
    <label className="field">
      <span>{label}</span>
      <input
        type={type}
        value={String(cfg[key] ?? "")}
        placeholder={ph}
        onChange={(e) => setCfg({ ...cfg, [key]: type === "number" ? Number(e.target.value) : e.target.value })}
      />
    </label>
  );

  const nav: { key: SettingsSection; label: string; icon: React.ReactNode }[] = [
    { key: "general", label: "通用", icon: ICO.general },
    { key: "notif", label: "通知", icon: ICO.bell },
    { key: "llm", label: "LLM 接入", icon: ICO.bolt },
    { key: "about", label: "关于", icon: ICO.info },
  ];

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal">
        <div className="modal-nav">
          {nav.map((n) => (
            <div key={n.key} className={`modal-nav-item ${section === n.key ? "active" : ""}`} onClick={() => setSection(n.key)}>
              <span className="mn-ico">{n.icon}</span>
              {n.label}
            </div>          ))}
        </div>
        <div className="modal-body">
          {section === "general" && (
            <>
              <div className="modal-h">界面与显示</div>
              <div className="setting-row">
                <div>
                  <div className="label">外观</div>
                  <div className="sub">跟随系统将随系统深浅色自动切换</div>
                </div>
                <select className="theme-select" value={appearance} onChange={(e) => onAppearance(e.target.value as Appearance)}>
                  <option value="system">跟随系统</option>
                  <option value="light">浅色</option>
                  <option value="dark">深色</option>
                </select>
              </div>
              <div className="setting-row">
                <div className="label">字体大小</div>
                <select className="theme-select" value={fontScale} onChange={(e) => onFontScale(e.target.value as FontScale)}>
                  <option value="small">小</option>
                  <option value="standard">标准</option>
                  <option value="large">大</option>
                </select>
              </div>
              {cfg.root && (
                <div className="setting-row">
                  <div>
                    <div className="label">数据目录</div>
                    <div className="sub">{cfg.root}</div>
                  </div>
                </div>
              )}
            </>
          )}
          {section === "notif" && (
            <>
              <div className="modal-h">通知</div>
              <p className="settings-note">窗口不在前台时，她来消息或发朋友圈会弹系统通知。</p>
              <div className="settings-actions">
                <button
                  className="primary"
                  onClick={async () => {
                    setNotif("发送中…");
                    setNotif(await notify("灯花", "这是一条测试通知"));
                  }}
                >
                  测试通知
                </button>
              </div>
              {notif && <div className="test-result">{notif}</div>}
            </>
          )}
          {section === "llm" && (
            <>
              <div className="modal-h">LLM 接入</div>
              <p className="settings-note">这是整个应用里唯一承认"这是软件"的地方。模型指向哪里都行，只要兼容 OpenAI 协议。</p>
              {field("Base URL", "baseUrl", "https://api.example.com", "text")}
              {field("API Key", "apiKey", "本地存储，不明文显示", "password")}
              {field("Model ID", "modelId", "自由填写", "text")}
              {field("上下文长度 (k)", "contextK", "16", "number")}
              <div className="setting-row">
                <div>
                  <div className="label">多模态</div>
                  <div className="sub">开启后她能看你发的图，也能回发图</div>
                </div>
                <input
                  type="checkbox"
                  checked={cfg.multimodal}
                  onChange={(e) => setCfg({ ...cfg, multimodal: e.target.checked })}
                />
              </div>
              <div className="settings-actions">
                <button className="primary" onClick={save} disabled={testing}>
                  保存
                </button>
                <button onClick={doTest} disabled={testing}>
                  测试连接
                </button>
              </div>
              {test && <div className="test-result">{test}</div>}
            </>
          )}
          {section === "about" && (
            <>
              <div className="modal-h">关于</div>
              <div className="setting-row">
                <div>
                  <div className="label">灯花 0.1.0</div>
                  <div className="sub">Shion Harness 可行性验证版。运行时：pi-agent-core + pi-ai；壳：Tauri 2。</div>
                </div>
              </div>
            </>
          )}
        </div>
        <button className="modal-close" onClick={onClose}>
          ×
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
