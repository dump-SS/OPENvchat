// 输出清洗（GOAL 6.3）。按顺序执行，九条规则。
// 纯函数：输入模型原始输出，输出发给 UI 的最终行 + 撤回标记。

export interface CleanResult {
  lines: string[]; // 清洗后的消息行（不含撤回行）
  recalls: string[]; // 带 [[RECALL]] 标记的撤回内容（不进 UI）
  images: string[]; // [[IMG:文件名]] 标记——她回发一张已有图（6.14 她发图通道）
  polluted: boolean; // 规则1判定整段污染
}

// 规则1 的污染前缀。命中即整段丢弃（模型在"应答助手"人格里，不是她）
const POLLUTION_PREFIXES = [
  "好的",
  "让我",
  "我想想",
  "嗯，让我",
  "抱歉",
  "对不起",
  "作为",
  "诗梦：",
  "诗梦:",
  "柳木诗梦：",
  "回复：",
  "回复:",
  "回答：",
  "答：",
];

// 规则8 的 emoji / 颜文字
const EMOJI_RE =
  /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F02F}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{200D}]/gu;
const KAOMOJI_RE = /(\^_?\^|T_T|TOT|\(\s*´.*?`\s*\)|（\s*´.*?`\s*）|[＝=]\s*[^=\s]{1,3}\s*[＝=]|\(^\S+$\)|>_<|o_o|@_@|-_-|;_;|QAQ|qwq|QAQ|orz|OTL)/gi;

export function clean(raw: string, maxLines = 3): CleanResult {
  let text = (raw ?? "").trim();
  const recalls: string[] = [];
  const images: string[] = [];

  // 规则0（撤回/回图标记先行）：[[RECALL]] 行抽出；行内 [[IMG:x]] 抽出为图片标记
  const kept: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let l = rawLine.trim();
    if (/\[+\s*RECALL\s*\]+/i.test(l)) {
      recalls.push(l.replace(/\[+\s*RECALL\s*\]+/gi, "").trim());
      continue;
    }
    // [[IMG:xxx.jpg]] —— 抽出标记，剩余文本保留（空则该行只发图）
    const imgMatches = [...l.matchAll(/\[+\s*IMG\s*:\s*([^\]\s]+)\s*\]+/gi)];
    if (imgMatches.length > 0) {
      for (const mm of imgMatches) images.push(mm[1]);
      l = l.replace(/\[+\s*IMG\s*:\s*[^\]\s]+\s*\]+/gi, "").trim();
    }
    kept.push(l);
  }
  text = kept.join("\n").trim();

  // 规则1：污染前缀 → 整段丢弃
  const pollution = POLLUTION_PREFIXES.find((p) => text.startsWith(p));
  if (pollution) {
    return { lines: [], recalls, images, polluted: true };
  }

  // 规则2：去 markdown 列表符号（要求符号后有空白，避免误吃 *动作* 的星号）
  let lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•·]\s+/, "").replace(/^\d+[.、)]\s+/, ""));

  // 规则3：去动作描写 *...* （...）【...】
  lines = lines.map((l) =>
    l
      .replace(/\*[^*\n]+\*/g, "")
      .replace(/（[^）]*）/g, "")
      .replace(/\([^)]*\)/g, "")
      .replace(/【[^】]*】/g, ""),
  );

  // 规则4：去外层引号包裹
  lines = lines.map((l) => {
    const m = l.match(/^["「『“]\s*([\s\S]*?)\s*["」』”]$/);
    return m ? m[1] : l;
  });

  // 规则5：去空行
  lines = lines.map((l) => l.trim()).filter((l) => l.length > 0);

  // 规则6：单条超 40 字 → 按句读切分（不截断）；
  // 另按 6.2 硬约束第4条：一条里塞多个完整短句 → 拆开（只按句末标点拆，逗号相连的保持一条）
  const split: string[] = [];
  for (const l of lines) {
    const segs = l
      .split(/(?<=[。！？!?])/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (l.length <= 40 && segs.length <= 1) {
      split.push(l);
      continue;
    }
    for (const seg of segs) {
      if (seg.length > 40) {
        // 超长无句末标点的段，按逗号再切
        const parts = seg.split(/(?<=[，,])/).filter((p) => p.trim().length > 0);
        for (const p of parts) if (p.trim()) split.push(p.trim());
      } else {
        split.push(seg);
      }
    }
  }
  lines = split;

  // 规则7：标点半角转全角（句末 + 中文字后的半角句读，SOUL：半角符号落在中文里像代码）
  lines = lines.map((l) => {
    let out = l;
    out = out.replace(/([\u4e00-\u9fa5])\./g, "$1。");
    out = out.replace(/([\u4e00-\u9fa5]),/g, "$1，");
    out = out.replace(/([\u4e00-\u9fa5])\?/g, "$1？");
    out = out.replace(/([\u4e00-\u9fa5])!/g, "$1！");
    if (/[.]$/.test(out) && !/\d\.$/.test(out)) out = out.slice(0, -1) + "。";
    if (/[?]$/.test(out)) out = out.slice(0, -1) + "？";
    if (/[,]$/.test(out)) out = out.slice(0, -1) + "，";
    if (/!$/.test(out)) out = out.slice(0, -1) + "！";
    return out;
  });

  // 规则8：去 emoji、颜文字
  lines = lines
    .map((l) => l.replace(EMOJI_RE, "").replace(KAOMOJI_RE, "").trim())
    .filter((l) => l.length > 0);

  // 规则9：条数上限
  lines = lines.slice(0, maxLines);

  return { lines, recalls, images, polluted: false };
}
