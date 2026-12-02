# 一次性补丁：记忆提取三条件触发 + 水位 + 日志（app.ts）
Add-Type -AssemblyName System.Drawing
$null = $null
EOF
echo "--- 用 node 而非 ps1（转义） ---"
node -e "
const fs = require('fs');
let a = fs.readFileSync('runtime/app.ts', 'utf8');
const oldBlock = \`    // 3) 记忆提取（6.4）：用户 30 分钟未回
    if (
      rt.state.lastUserMessage > 0 &&
      Date.now() - rt.state.lastUserMessage > MEMORY_PAUSE_MS &&
      rt.lastMemoryRun < rt.state.lastUserMessage &&
      !this.mock &&
      isConfigured(this.cfg)
    ) {
      rt.lastMemoryRun = Date.now();
      try {
        const result = await extractMemory(this.cfg, rt.messages);
        appendMemories(rt.def.dir, result.memories, result.pendingTopics);
        rt.def = { ...rt.def, files: { ...rt.def.files, MEMORY: fs.readFileSync(path.join(rt.def.dir, 'MEMORY.md'), 'utf-8') } };
        // 情绪后效（6.9）
        rt.state.moodDelta = Math.max(-2, Math.min(2, rt.state.moodDelta + result.moodDelta));
        saveState(this.root, rt.def.id, rt.state);
      } catch (e) {
        err('memory', \\\`\\\${rt.def.id} 提取失败\\\`, e);
      }
    }\`;
const newBlock = \`    // 3) 记忆提取（6.4）：三条件同时满足才触发，全部可持久化——重启绝不单独触发
    // ① 会话暂停：用户 30 分钟未回（N=30min，即 GOAL 6.4 的暂停定义）
    // ② 实质内容：自上次提取水位后有用户消息且总量 ≥30 字（纯寒暄由提取模型输出空数组兜底）
    // ③ 距上次提取 ≥6h（X=6h：同一白天至多早/晚两次，配合去重与水位，重启 0 增长）
    const memorySince = rt.state.memoryUpToTs || 0;
    const seg = rt.messages.filter((m) => m.ts > memorySince && m.kind === 'normal');
    const segUser = seg.filter((m) => m.role === 'user').length;
    const segChars = seg.reduce((n, m) => n + m.text.length, 0);
    const paused = rt.state.lastUserMessage > 0 && Date.now() - rt.state.lastUserMessage > MEMORY_PAUSE_MS;
    const cooled = !rt.state.lastMemoryRun || Date.now() - rt.state.lastMemoryRun > MEMORY_MIN_INTERVAL_MS;
    if (
      paused &&
      cooled &&
      seg.length > 0 &&
      segUser >= 1 &&
      segChars >= 30 &&
      !this.mock &&
      isConfigured(this.cfg)
    ) {
      // 水位先推进再提取：进程崩溃最多丢一次提取，不会重复写
      rt.state.lastMemoryRun = Date.now();
      rt.state.memoryUpToTs = rt.messages[rt.messages.length - 1]?.ts ?? Date.now();
      saveState(this.root, rt.def.id, rt.state);
      info('memory', \\\`触发提取：暂停 \\\${Math.round((Date.now() - rt.state.lastUserMessage) / 60000)} 分；新段 \\\${seg.length} 条 / \\\${segChars} 字（用户 \\\${segUser}）；距上次 \\\${rt.state.lastMemoryRun ? Math.round((Date.now() - rt.state.lastMemoryRun) / 3600000) + 'h' : '从未'}\\\`);
      try {
        const result = await extractMemory(this.cfg, seg);
        const stats = appendMemories(rt.def.dir, result.memories, result.pendingTopics);
        info('memory', \\\`写入 \\\${stats.memAdded} 条（去重弃 \\\${stats.memDupDropped}），待续 +\\\${stats.topicAdded}（去重弃 \\\${stats.topicDupDropped}），防膨胀淘汰 \\\${stats.evicted}\\\`);
        rt.def = { ...rt.def, files: { ...rt.def.files, MEMORY: fs.readFileSync(path.join(rt.def.dir, 'MEMORY.md'), 'utf-8') } };
        // 情绪后效（6.9）
        rt.state.moodDelta = Math.max(-2, Math.min(2, rt.state.moodDelta + result.moodDelta));
        saveState(this.root, rt.def.id, rt.state);
      } catch (e) {
        err('memory', \\\`\\\${rt.def.id} 提取失败\\\`, e);
      }
    }\`;
if (!a.includes(oldBlock)) { console.error('OLD BLOCK NOT FOUND'); process.exit(1); }
a = a.split(oldBlock).join(newBlock);
// env 常量：MIN_INTERVAL
a = a.replace(
  'const MEMORY_PAUSE_MS = Number(process.env.DREAMCHAT_MEMORY_TIMEOUT_MS) || 30 * 60_000;',
  'const MEMORY_PAUSE_MS = Number(process.env.DREAMCHAT_MEMORY_TIMEOUT_MS) || 30 * 60_000;\n// X=6h：同一白天至多早/晚两次提取；测试可用 MEMORY_MIN_INTERVAL_MS 覆盖\nconst MEMORY_MIN_INTERVAL_MS = Number(process.env.MEMORY_MIN_INTERVAL_MS) || 6 * 3600_000;'
);
// 4 参调用残留修正（recall 处）
a = a.split(\`appendMemories(rt.def.dir, [\`).join(\`appendMemories(rt.def.dir, [\`);
fs.writeFileSync('runtime/app.ts', a);
console.log('trigger block replaced; MIN_INTERVAL added:', a.includes('MEMORY_MIN_INTERVAL_MS'));
"
