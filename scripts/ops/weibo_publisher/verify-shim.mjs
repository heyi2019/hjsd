// shim 验证：用真实 Playwright 页面注入 shim + 宿主桥，验证核心 API 映射。
// 不加载扩展业务模块、不碰专用浏览器 profile、不联网。
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { createHost } from "./host.mjs";
import { createStaticServer, listen } from "./serve.mjs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = new URL("../../../", import.meta.url);
const addon = fileURLToPath(new URL("desktop/workbench/weibo_publisher", root));
const shimSource = await readFile(new URL("desktop/workbench/weibo_publisher/host-shim.js", root), "utf8");

const web = createStaticServer(addon);
const webPort = await listen(web, 0);
const baseUrl = `http://127.0.0.1:${webPort}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const stateFile = join(tmpdir(), `weibo-shim-verify-${Date.now()}.json`);

try {
  const host = await createHost(context, { stateFile, baseUrl, manifest: { version: "0.8.1" } });
  await context.addInitScript(shimSource);
  await context.exposeBinding("__host", async (_s, method, args) => host.bridge(method, args));

  const page = await context.newPage();
  await page.goto("about:blank");
  await page.setContent("<!doctype html><title>shim test</title><body>ok</body>");

  const results = [];
  const check = (name, ok, detail) => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail !== undefined ? " — " + detail : ""}`);
  };

  await page.evaluate(async () => { await chrome.storage.local.set({ foo: "bar", n: 42 }); });
  const got = await page.evaluate(async () => chrome.storage.local.get(["foo", "n"]));
  check("storage.local set/get", got.foo === "bar" && got.n === 42, JSON.stringify(got));

  const withDefault = await page.evaluate(async () => chrome.storage.local.get({ foo: "x", missing: "def" }));
  check("storage.local default values", withDefault.foo === "bar" && withDefault.missing === "def", JSON.stringify(withDefault));

  const cb = await page.evaluate(() => new Promise(resolve => chrome.storage.local.get("foo", v => resolve(v.foo))));
  check("storage.local callback", cb === "bar", String(cb));

  await page.evaluate(async () => chrome.storage.session.set({ s: 1 }));
  const sess = await page.evaluate(async () => chrome.storage.session.get("s"));
  const localLeak = await page.evaluate(async () => chrome.storage.local.get("s"));
  check("storage.session isolated", sess.s === 1 && localLeak.s === undefined, JSON.stringify({ sess, localLeak }));

  // executeScript 目标页：当前页（about:blank 风格，无业务 JS）
  const tabId = page.__yyxTabId;
  const evalResult = await page.evaluate(async id => {
    const [entry] = await chrome.scripting.executeScript({ target: { tabId: id }, func: (a, b) => a + b, args: [3, 4] });
    return entry.result;
  }, tabId);
  check("scripting.executeScript", evalResult === 7, String(evalResult));

  const composite = await page.evaluate(async id => {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: x => { const twice = v => v * 2; return twice(x); },
      args: [21],
    });
    return entry.result;
  }, tabId);
  check("executeScript self-contained helper", composite === 42, String(composite));

  const url = await page.evaluate(async () => chrome.runtime.getURL("panel.html"));
  check("runtime.getURL", url === baseUrl + "/panel.html", url);

  const msg = await page.evaluate(async () => {
    chrome.runtime.onMessage.addListener((m, sender, respond) => {
      if (m.type === "ping") { respond({ pong: true }); return true; }
    });
    return chrome.runtime.sendMessage({ type: "ping" });
  });
  check("runtime message bus", msg?.pong === true, JSON.stringify(msg));

  const tabs = await page.evaluate(async () => chrome.tabs.query({ url: "<all_urls>" }));
  check("tabs.query", Array.isArray(tabs) && tabs.length >= 1, JSON.stringify(tabs.length));

  await host.flush();
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
} finally {
  await context.close();
  await browser.close();
  web.close();
}
