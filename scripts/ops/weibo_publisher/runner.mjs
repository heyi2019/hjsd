// 阶段 2 本机执行器：Playwright 普通页面 + chrome shim 替代浏览器扩展。
// 现有 4162 行 JS 不改，通过 window.chrome 兼容层运行。
// 用法：node scripts/ops/weibo_publisher/runner.mjs [--port 8791] [--headless] [--profile DIR] [--smoke]
//   [--erp http://127.0.0.1:8123] [--dev-user admin | --token <jwt>]
// 配 --erp 时本机 storage 与 ERP state API 双向同步；不配则仅落盘。
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createHost } from "./host.mjs";
import { createStaticServer, listen } from "./serve.mjs";
import { createCommandPump } from "./commandPump.mjs";
import { createCaptchaControl } from "./captchaControl.mjs";

const argv = process.argv.slice(2);
const value = flag => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
const rpcPort = Number(value("--port") || 8791);
const headless = argv.includes("--headless");
const smoke = argv.includes("--smoke");
const erpBase = value("--erp") ?? "http://127.0.0.1:8123";
const stateApi = erpBase ? { baseUrl: erpBase, devUser: value("--dev-user") || "admin", token: value("--token") } : null;

const root = new URL("../../../", import.meta.url);
const addon = fileURLToPath(new URL("desktop/workbench/weibo_publisher", root));
const profile = value("--profile") || fileURLToPath(new URL("runtime/weibo-publisher/browser", root));
const stateFile = fileURLToPath(new URL("runtime/weibo-publisher/state.json", root));
const shimSource = await readFile(new URL("desktop/workbench/weibo_publisher/host-shim.js", root), "utf8");

const web = createStaticServer(addon);
const webPort = await listen(web, 0);
const baseUrl = `http://127.0.0.1:${webPort}`;

const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium", headless,
});
const host = await createHost(context, { stateFile, baseUrl, manifest: { version: "0.8.1" }, stateApi });

// 每个新页面：先装 shim，再暴露宿主桥。
await context.addInitScript(shimSource);
await context.exposeBinding("__host", async (_source, method, args) => host.bridge(method, args));

context.on("page", page => {
  if (page.__yyxTabId != null) return;
  const id = performance.now().toString(36);
  page.__yyxTabId = id;
});

// 面板页：加载原扩展 UI（panel.js 及全部业务模块，经 shim 调宿主）。
const panel = context.pages()[0] || await context.newPage();
const pageErrors = [];
panel.on("pageerror", err => pageErrors.push(String(err)));
await panel.goto(`${baseUrl}/panel.html`, { waitUntil: "domcontentloaded" });
await panel.waitForTimeout(1500);
if (smoke) {
  console.log(JSON.stringify({
    ok: pageErrors.length === 0,
    chromePresent: await panel.evaluate(() => typeof window.chrome === "object"),
    version: await panel.evaluate(() => window.chrome?.runtime?.getManifest?.().version),
    title: await panel.title(),
    errors: pageErrors,
  }));
  await host.flush();
  await context.close();
  web.close();
  process.exit(pageErrors.length ? 1 : 0);
}

// ERP 后端下发任务的本地 RPC（阶段 1 state API 的桥接预留）。
const http = await import("node:http");
const captcha = createCaptchaControl(context);
const readBody = req => new Promise((resolve, reject) => {
  let data = "";
  req.on("data", c => { data += c; if (data.length > 1e6) reject(new Error("请求体过大")); });
  req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
  req.on("error", reject);
});
const rpc = http.createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const path = (req.url || "").split("?")[0];
  if (path === "/captcha/open" && req.method === "POST") {
    try { res.end(JSON.stringify({ ok: true, ...await captcha.open((await readBody(req)).platform) })); }
    catch (err) { res.writeHead(500).end(JSON.stringify({ ok: false, error: String(err?.message || err) })); }
    return;
  }
  if (path === "/captcha/snapshot" && req.method === "POST") {
    try { res.end(JSON.stringify({ ok: true, ...await captcha.snapshot((await readBody(req)).tabKey) })); }
    catch (err) { res.writeHead(500).end(JSON.stringify({ ok: false, error: String(err?.message || err) })); }
    return;
  }
  if (path === "/captcha/action" && req.method === "POST") {
    try {
      const body = await readBody(req);
      res.end(JSON.stringify({ ok: true, ...await captcha.action(body.tabKey, body.action) }));
    } catch (err) { res.writeHead(500).end(JSON.stringify({ ok: false, error: String(err?.message || err) })); }
    return;
  }
  if (req.url === "/health") { res.end(JSON.stringify({ ok: true, pages: context.pages().length, sync: host.getSyncStatus() })); return; }
  if (req.url === "/state" && req.method === "GET") { res.end(JSON.stringify(host.getState())); return; }
  if (req.url === "/sync" && req.method === "POST") {
    try { await host.pull(); res.end(JSON.stringify({ ok: true, sync: host.getSyncStatus() })); }
    catch (err) { res.writeHead(500).end(JSON.stringify({ ok: false, error: String(err?.message || err) })); }
    return;
  }
  res.writeHead(404).end(JSON.stringify({ error: "not found" }));
});
await listen(rpc, rpcPort);

console.log(`[weibo-runner] 面板 ${baseUrl}/panel.html`);
console.log(`[weibo-runner] RPC http://127.0.0.1:${rpcPort}/health`);

const pump = createCommandPump({ stateApi, panel });
if (stateApi) await pump.start();

const shutdown = async () => {
  pump.stop();
  await host.flush();
  await context.close();
  web.close(); rpc.close();
};
process.on("SIGINT", () => { shutdown().finally(() => process.exit(0)); });
