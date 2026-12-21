// A7：撤回真清除。技术设计 4.9「用户撤回的消息原文只有用户」。
//
// 为什么这条重要：她如果知道原文，「撤什么了」这句话就不可能是真问，只能是演。
// 而且原文不能留在磁盘上——否则重启后 loadRecent 会把它读回她的上下文。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { App } from "../runtime/app.ts";
import { appendMessage, removeMessage, loadRecent } from "../runtime/session.ts";
import { charPaths } from "../runtime/paths.ts";
import { tmpRoot, writeCharDir, writeWorldDir } from "./helpers.ts";
import type { ChatMessage } from "../runtime/types.ts";

const SECRET = "我把她的照片设成壁纸了这件事绝对不能让她知道";

function makeMsg(id: string, text: string, ts: number): ChatMessage {
  return { id, charId: "测试角色", role: "user", text, ts, kind: "normal" };
}

test("A7 removeMessage 从会话文件里物理删除原文", () => {
  const dir = path.join(tmpRoot(), "sessions");
  const ts = Date.parse("2026-10-28T10:00:00Z");
  appendMessage(dir, makeMsg("m-1", "第一条", ts));
  appendMessage(dir, makeMsg("m-2", SECRET, ts));
  appendMessage(dir, makeMsg("m-3", "第三条", ts));

  assert.equal(removeMessage(dir, "m-2", ts), true);

  const raw = fs
    .readdirSync(dir)
    .map((f) => fs.readFileSync(path.join(dir, f), "utf-8"))
    .join("\n");
  assert.ok(!raw.includes(SECRET), "会话文件里还有原文");
  assert.equal(loadRecent(dir).length, 2, "其余两条应原样保留");
  assert.equal(removeMessage(dir, "不存在的 id", ts), false, "删不存在的应返回 false 且不动文件");
});

test("A7 撤回后原文在全链路消失（内存 / 会话文件 / 状态.json）", async () => {
  const root = tmpRoot();
  writeCharDir(root, "测试角色", {
    IDENTITY: "**Name:** 测试角色",
    SOUL: "话少。",
    此刻: "在寮。",
  });
  writeWorldDir(root, "测试世界", { 空间: "海边。" });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "config", "llm.json"),
    JSON.stringify({ baseUrl: "https://example.invalid", apiKey: "dummy", modelId: "dummy" }),
    "utf-8",
  );

  process.env.DREAMCHAT_MOCK = "1";
  process.env.DREAMCHAT_DATA_ROOT = root;

  const app = new App(() => {}, root);
  await app.start();
  try {
    await app.onUserMessage("测试角色", SECRET);
    const userMsg = app
      .getCharMessages("测试角色")
      .find((m) => m.role === "user" && m.text === SECRET);
    assert.ok(userMsg, "撤回前这条消息应该在");

    await app.onUserRecall("测试角色", userMsg.id);

    const inMemory = JSON.stringify(app.getCharMessages("测试角色"));
    assert.ok(!inMemory.includes(SECRET), "内存消息里还有原文");

    const sessionDir = charPaths(root, "测试角色").sessionDir;
    const onDisk = fs.existsSync(sessionDir)
      ? fs
          .readdirSync(sessionDir)
          .map((f) => fs.readFileSync(path.join(sessionDir, f), "utf-8"))
          .join("\n")
      : "";
    assert.ok(!onDisk.includes(SECRET), "会话文件里还有原文");

    const stateRaw = fs.readFileSync(charPaths(root, "测试角色").state, "utf-8");
    assert.ok(!stateRaw.includes(SECRET), "状态.json 里还有原文");
    const state = JSON.parse(stateRaw);
    assert.equal(state.recalledByUser.length, 1, "应留下一条撤回记录");
    assert.deepEqual(
      Object.keys(state.recalledByUser[0]).sort(),
      ["length", "messageId", "ts"],
      "撤回记录只留元信息，不许有原文字段",
    );
  } finally {
    app.stop();
  }
});
