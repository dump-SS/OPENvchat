// 本地服务：静态前端 + JSON API + SSE 推送。端口 8787。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { App, mimeOf } from "../runtime/app.ts";
import { testConnection } from "../runtime/llm.ts";
import type { PushEvent } from "../runtime/types.ts";
import { resolveRoot, charPaths } from "../runtime/paths.ts";
import { err, info } from "../runtime/logger.ts";

const PORT = Number(process.env.PORT ?? 8787);
const root = resolveRoot();
// 前端产物位置：开发（app/dist，在 server 的上一级）或侧车（server-bundle/dist，与本文件同级）
const HERE = import.meta.dirname;
const DIST =
  [path.join(HERE, "..", "dist"), path.join(HERE, "dist")].find((d) =>
    fs.existsSync(path.join(d, "index.html")),
  ) ?? path.join(HERE, "..", "dist");

const sseClients = new Set<http.ServerResponse>();

function push(e: PushEvent): void {
  const data = `data: ${JSON.stringify(e)}\n\n`;
  for (const res of sseClients) res.write(data);
}

const app = new App(push, root);

function json(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}") as T;
  } catch {
    return {} as T;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(res: http.ServerResponse, urlPath: string): boolean {
  let p = urlPath === "/" ? "/index.html" : urlPath;
  p = p.split("?")[0];
  const file = path.join(DIST, p);
  if (!file.startsWith(DIST)) return false;
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // SPA fallback
    const idx = path.join(DIST, "index.html");
    if (fs.existsSync(idx)) {
      res.writeHead(200, { "Content-Type": MIME[".html"] });
      res.end(fs.readFileSync(idx));
      return true;
    }
    return false;
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
  res.end(fs.readFileSync(file));
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  try {
    // SSE
    if (url.pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(":ok\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (url.pathname === "/api/state" && req.method === "GET") {
      return json(res, 200, {
        chars: app.getChars(),
        messages: app.getChars().length ? app.getCharMessages(app.getChars()[0].id) : [],
        moments: app.getMoments(),
        configured: Boolean(app.cfg.baseUrl && app.cfg.modelId),
        multimodal: Boolean(app.cfg.multimodal),
      });
    }

    if (url.pathname === "/api/messages" && req.method === "GET") {
      const charId = url.searchParams.get("char") ?? "";
      return json(res, 200, { messages: app.getCharMessages(charId) });
    }

    if (url.pathname === "/api/config" && req.method === "GET") {
      return json(res, 200, { ...app.getConfig(), root: app.root });
    }

    if (url.pathname === "/api/config" && req.method === "POST") {
      const body = await readBody<Record<string, unknown>>(req);
      // 只传出现的字段：部分更新不得清空其他项
      const patch: Partial<import("../runtime/types.ts").LLMConfig> = {};
      if (typeof body.baseUrl === "string") patch.baseUrl = body.baseUrl;
      if (typeof body.apiKey === "string" && body.apiKey !== "********") patch.apiKey = body.apiKey;
      if (typeof body.modelId === "string") patch.modelId = body.modelId;
      if (body.contextK !== undefined) patch.contextK = Number(body.contextK) || 16;
      if (body.multimodal !== undefined) patch.multimodal = Boolean(body.multimodal);
      return json(res, 200, app.setConfig(patch));
    }

    if (url.pathname === "/api/config/test" && req.method === "POST") {
      const body = await readBody<Record<string, unknown>>(req);
      // 支持直接测未保存的值（key 打码时用已存的）
      const patch: Record<string, string> = {};
      for (const k of ["baseUrl", "apiKey", "modelId"]) {
        const v = body[k];
        if (typeof v === "string" && v && v !== "********") patch[k] = v;
      }
      app.setConfig(patch as never);
      const result = await testConnection(app.cfg);
      return json(res, 200, result); // 结果只显示在设置页（红线）
    }

    // 图片通道（6.14）：用户发图上传 {char, dataUrl} → 存 sessions/<char>/images/
    if (url.pathname === "/api/image" && req.method === "POST") {
      const body = await readBody<{ char?: string; dataUrl?: string }>(req);
      if (!body.char || !body.dataUrl?.startsWith("data:")) return json(res, 400, { error: "参数缺失" });
      const m = body.dataUrl.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
      if (!m) return json(res, 400, { error: "不是图片" });
      const ext = m[1].includes("png") ? "png" : m[1].includes("gif") ? "gif" : m[1].includes("webp") ? "webp" : "jpg";
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.${ext}`;
      const dir = path.join(charPaths(root, body.char).sessionDir, "images");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id), Buffer.from(m[2], "base64"));
      info("image", `${body.char} 收到图 ${id} (${(m[2].length * 0.75 / 1024).toFixed(0)}KB)`);
      return json(res, 200, { ok: true, imageId: id });
    }

    // 图片读取：/api/media/<char>/<file>
    if (url.pathname.startsWith("/api/media/") && req.method === "GET") {
      const parts = url.pathname.split("/").filter(Boolean); // api media char file
      const [charId, file] = parts.slice(2);
      if (!charId || !file || file.includes("..")) return json(res, 404, { error: "not found" });
      const p = app.imagePath(decodeURIComponent(charId), decodeURIComponent(file));
      if (!fs.existsSync(p)) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "Content-Type": mimeOf(file) });
      res.end(fs.readFileSync(p));
      return;
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      const body = await readBody<{ char?: string; text?: string; quoteOf?: string; imageId?: string }>(req);
      if (!body.char || (!body.text && !body.imageId)) return json(res, 400, { error: "参数缺失" });
      void app.onUserMessage(body.char, body.text ?? "", body.quoteOf, body.imageId); // 异步：不等生成
      return json(res, 200, { ok: true });
    }

    if (url.pathname === "/api/recall" && req.method === "POST") {
      const body = await readBody<{ char?: string; messageId?: string }>(req);
      if (!body.char || !body.messageId) return json(res, 400, { error: "参数缺失" });
      const ok = await app.onUserRecall(body.char, body.messageId);
      return json(res, ok ? 200 : 404, { ok });
    }

    if (url.pathname === "/api/moments/like" && req.method === "POST") {
      const body = await readBody<{ id?: string }>(req);
      const { likeMoment } = await import("../runtime/moments.ts");
      const post = body.id ? likeMoment(root, body.id) : null;
      return json(res, post ? 200 : 404, post ?? { error: "not found" });
    }

    if (url.pathname === "/api/moments/comment" && req.method === "POST") {
      const body = await readBody<{ id?: string; text?: string }>(req);
      const { commentMoment, charReplyToComment } = await import("../runtime/moments.ts");
      const post = body.id && body.text ? commentMoment(root, body.id, body.text) : null;
      if (post && Math.random() < 0.3) {
        // 她有几率回一个字或不理（6.8）
        const replies = ["嗯", "……", "看到了", "哦"];
        charReplyToComment(root, body.id!, replies[Math.floor(Math.random() * replies.length)]);
      }
      return json(res, post ? 200 : 404, post ?? { error: "not found" });
    }

    if (url.pathname.startsWith("/api/")) {
      return json(res, 404, { error: "unknown" });
    }

    if (!serveStatic(res, url.pathname)) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("前端未构建：先 npm run build:ui");
    }
  } catch (e) {
    err("http", url.pathname, e);
    json(res, 500, { error: "internal" });
  }
});

void app.start().then(() => {
  info("server", `dreamchat 运行于 http://localhost:${PORT}`);
});

server.listen(PORT);
