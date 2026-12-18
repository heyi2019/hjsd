// 集成验证：host 的 storage ↔ ERP state API 双向同步（mock ERP 带 revision 乐观锁）。
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createHost } from "./host.mjs";
import { createStaticServer, listen } from "./serve.mjs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../../../", import.meta.url);
const addon = fileURLToPath(new URL("desktop/workbench/weibo_publisher", root));
const shimSource = await readFile(new URL("desktop/workbench/weibo_publisher/host-shim.js", root), "utf8");

// mock ERP：复刻 GET/PUT state 的 revision 语义。
let remote = { revision: "00000000-0000-0000-0000-000000000000", jobs: [], archives: [], captures: [], assets: [], settings: {} };
let calls = [];
const erp = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url === "/api/workbench/weibo/state" && req.method === "GET") {
    res.end(JSON.stringify(remote)); return;
  }
  if (req.url === "/api/workbench/weibo/state" && req.method === "PUT") {
    let body = ""; for await (const c of req) body += c;
    const input = JSON.parse(body);
    calls.push(input);
    if (input.revision !== remote.revision) { res.writeHead(409).end(JSON.stringify({ code: "VERSION_CONFLICT" })); return; }
    remote = { ...input, revision: "rev-" + (calls.length + 1) };
    res.end(JSON.stringify(remote)); return;
  }
  res.writeHead(404).end();
});
const erpPort = await listen(erp, 0);

const web = createStaticServer(addon);
const webPort = await listen(web, 0);
const baseUrl = `http://127.0.0.1:${webPort}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const stateFile = join(tmpdir(), `weibo-sync-verify-${Date.now()}.json`);
const results = [];
const check = (name, ok, detail) => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " — " + detail : ""}`);
};

try {
  const host = await createHost(context, {
    stateFile, baseUrl, manifest: { version: "0.8.1" },
    stateApi: { baseUrl: `http://127.0.0.1:${erpPort}`, devUser: "admin" },
  });
  await context.addInitScript(shimSource);
  await context.exposeBinding("__host", async (_s, method, args) => host.bridge(method, args));

  const page = await context.newPage();
  await page.goto("about:blank");
  await page.setContent("<!doctype html><title>sync test</title>");

  // 1. 首次 pull：ERP 预置一条任务，host 启动时应拉到本地
  remote = {
    revision: "rev-1",
    jobs: [{ id: "11111111-1111-1111-1111-111111111111", goods: "00123", code: "YYW001",
      status: "ready", batch: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", price: "110.00", payload: { copy: "来自ERP" } }],
    archives: [], captures: [], assets: [],
    settings: { interval: "88", daily: "3" },
  };
  await host.pull();
  const pulled = await page.evaluate(async () => chrome.storage.local.get("jobs"));
  check("首次 pull：ERP → 本地", pulled.jobs?.[0]?.copy === "来自ERP", JSON.stringify(pulled.jobs?.[0]?.copy));
  const interval = await page.evaluate(async () => chrome.storage.local.get("interval"));
  check("首次 pull：settings", interval.interval === "88", String(interval.interval));

  // 2. 页面写 storage → 防抖 push 到 ERP
  await page.evaluate(async () => {
    await chrome.storage.local.set({
      jobs: [{ id: "22222222-2222-2222-2222-222222222222", goods: "00456", code: "YYW009",
        status: "ready", batch: "cccccccc-cccc-cccc-cccc-cccccccccccc", price: "200.00", copy: "本地新增" }],
      interval: "77",
      descriptionLibrary: { samples: [1], updated: 1 }, // 本地独有，不应回存
    });
  });
  await new Promise(r => setTimeout(r, 800)); // 等防抖
  check("push：本地 → ERP", remote.jobs?.[0]?.code === "YYW009" && remote.jobs?.[0]?.payload?.copy === "本地新增", JSON.stringify(remote.jobs?.[0]));
  check("push：settings 同步", remote.settings?.interval === "77", String(remote.settings?.interval));
  check("push：本地独有键不回存", !("descriptionLibrary" in remote), "descriptionLibrary 未出现在 ERP 快照");

  // 3. revision 正确推进
  const status = host.getSyncStatus();
  check("revision 推进", status.enabled && status.revision !== "00000000-0000-0000-0000-000000000000", JSON.stringify(status));
  check("无同步错误", status.error === null, String(status.error));

  await host.flush();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed`);
  if (passed !== results.length) process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
  web.close(); erp.close();
}
