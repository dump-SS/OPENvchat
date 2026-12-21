# 灯花（OPENvchat）

本地运行的角色扮演对话 harness：Tauri 2 壳 + Node 侧车 + React 前端。
角色有独立时区、作息、日程、情绪；界面只显示角色说的话，错误只进日志。

## 跑起来

```bash
cd app
npm install
npm run build:ui      # 前端产物 → app/dist（不入库，必须本地构建）
npm test              # 验收断言，全绿再动手
cp ../config/llm.example.json ../config/llm.json   # 填自己的 key
npm start             # http://localhost:8787
```

不需要 Rust / Tauri：只做 runtime 的活不碰壳。

## 先读什么

1. `docs/协作开发规范.md` — 怎么接活、怎么算做完、什么不能改
2. `docs/长期开发企划.md` 第一章 + 第四章 — 现在有什么、按什么顺序做
3. `docs/体验白皮书.md` 总原则 + 第七节验收表 — 要做成什么样
4. `docs/技术设计.md` 第一章三条铁律 — 什么绝对不能做

接任务卡时再读对应小节，别从头通读。

## 四条不能碰的

- 不把情绪 / 意图 / 结论标签放进 prompt（生成器一旦知道"这是关心"，她就开始演）
- 不改 `characters/`、`worlds/` 原文（新增文件可以）
- 不在真实数据根跑生成类测试（用临时目录）
- 不直接 push master（走 PR，CI 必须绿）

完整规则在 `docs/协作开发规范.md`。

## 仓库结构

```
app/runtime/      纯 TS 运行时（宿主无关）
app/server/       本地服务：静态页 + JSON API + SSE（8787）
app/ui/           React 前端
app/src-tauri/    Tauri 壳
app/tests/        验收断言（node:test + 临时数据根）
characters/       角色设定（散文）+ manifest.yaml（隔离白名单）
worlds/           世界设定
docs/             白皮书 / 技术设计 / 企划 / 协作规范 / 决策记录
```
