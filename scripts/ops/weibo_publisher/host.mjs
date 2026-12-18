// Playwright 宿主：为 host-shim.js 提供 window.__host(method, args) 的 Node 侧实现。
// storage 落盘在 runtime/weibo-publisher/state.json；配置 stateApi 时双向同步到 ERP。
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { toState, fromState, mergeIntoLocal } from "./adapter.mjs";

const now = () => Date.now();

export async function createHost(context, { stateFile, baseUrl, manifest, stateApi }) {
  const memory = { local: {}, session: {} };
  const listeners = new Set();
  const tabs = new Map(); // tabId -> Playwright Page
  const alarms = new Map();
  let nextTabId = 1;
  let currentTabId = null;
  let revision = "00000000-0000-0000-0000-000000000000";
  let syncing = false;
  let syncError = null;

  async function loadState() {
    try {
      const raw = JSON.parse(await readFile(stateFile, "utf8"));
      if (raw && typeof raw === "object") memory.local = { ...raw };
    } catch { /* 首次运行无存档 */ }
    if (stateApi) await pullFromErp();
  }

  async function writeDisk() {
    await mkdir(dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify(memory.local), "utf8");
  }

  function apiHeaders() {
    const headers = { "Content-Type": "application/json" };
    if (stateApi.token) headers.Authorization = `Bearer ${stateApi.token}`;
    else headers["X-Dev-User"] = stateApi.devUser || "admin";
    return headers;
  }

  async function pullFromErp() {
    const url = stateApi.baseUrl.replace(/\/$/, "") + "/api/workbench/weibo/state";
    const res = await fetch(url, { headers: apiHeaders() });
    if (!res.ok) throw new Error(`拉取 ERP 状态失败：HTTP ${res.status}`);
    const state = await res.json();
    const { flat, revision: rev } = fromState(state);
    memory.local = mergeIntoLocal(memory.local, flat);
    revision = rev;
    await writeDisk();
  }

  async function pushToErp() {
    const url = stateApi.baseUrl.replace(/\/$/, "") + "/api/workbench/weibo/state";
    const body = toState(memory.local, revision);
    const res = await fetch(url, { method: "PUT", headers: apiHeaders(), body: JSON.stringify(body) });
    if (res.status === 409) {
      // 并发冲突：重新拉取并合并本地改动，下一轮重试，不覆盖对方。
      await pullFromErp();
      syncError = "状态已在其他窗口更新，已重新同步";
      return;
    }
    if (!res.ok) throw new Error(`推送 ERP 状态失败：HTTP ${res.status}`);
    const state = await res.json();
    revision = state.revision;
    syncError = null;
  }

  let persistTimer = null;
  function persistSoon() {
    if (persistTimer) return;
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      if (syncing) return persistSoon();
      syncing = true;
      try {
        if (stateApi) await pushToErp();
        await writeDisk();
      } catch (err) {
        syncError = String(err?.message || err);
        await writeDisk(); // ERP 不可用时仍落本地，待下次重试
      } finally {
        syncing = false;
      }
    }, 300);
  }

  const pageById = id => tabs.get(Number(id)) || context.pages().find(p => p.__yyxTabId === Number(id));

  function normalizeKeys(keys, area) {
    if (keys == null) return { ...memory[area] };
    if (typeof keys === "string") return { [keys]: memory[area][keys] };
    if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, memory[area][k]]));
    if (typeof keys === "object") return Object.fromEntries(Object.keys(keys).map(k => [k, memory[area][k] ?? keys[k]]));
    return {};
  }

  async function broadcast(area, items) {
    const changes = Object.fromEntries(Object.keys(items).map(k => [k, {
      oldValue: memory[area][k], newValue: items[k],
    }]));
    for (const page of context.pages()) {
      try { await page.evaluate(({ changes, area }) =>
        window.dispatchEvent(new CustomEvent("yyx:storage-changed", { detail: { changes, area } })),
        { changes, area });
      } catch { /* 页面可能已关闭 */ }
    }
  }

  const methods = {
    async "storage.get"({ area, keys }) { return normalizeKeys(keys, area); },
    async "storage.set"({ area, items }) {
      Object.assign(memory[area], items);
      if (area === "local") persistSoon();
      await broadcast(area, items);
    },
    async "storage.remove"({ area, keys }) {
      const list = Array.isArray(keys) ? keys : [keys];
      const removed = {};
      for (const k of list) { if (k in memory[area]) removed[k] = { oldValue: memory[area][k] }; delete memory[area][k]; }
      if (area === "local") persistSoon();
      await broadcast(area, removed);
    },
    async "storage.clear"({ area }) {
      memory[area] = {};
      if (area === "local") persistSoon();
      await broadcast(area, {});
    },

    async "scripting.executeScript"({ tabId, fnSource, args, allFrames }) {
      const page = tabId != null ? pageById(tabId) : context.pages()[0];
      if (!page) throw new Error("目标标签页不存在");
      // 函数源码在目标页重建为函数后调用；args 均为可序列化普通数据。
      const result = await page.evaluate(({ src, args }) => {
        const fn = Function("return (" + src + ")")();
        return fn(...args);
      }, { src: fnSource, args });
      return [{ result }];
    },

    async "tabs.create"({ url, active }) {
      const page = await context.newPage();
      const id = nextTabId++;
      page.__yyxTabId = id;
      tabs.set(id, page);
      if (url && url !== "about:blank") await page.goto(url, { waitUntil: "domcontentloaded" }).catch(() => {});
      if (active !== false) await page.bringToFront().catch(() => {});
      return { id, url: url || "about:blank", active: active !== false };
    },
    async "tabs.get"({ id }) {
      const page = pageById(id);
      if (!page) throw new Error("标签页不存在");
      return { id: Number(id), url: page.url(), active: page === context.pages().at(-1) };
    },
    async "tabs.getCurrent"() {
      return currentTabId ? { id: currentTabId } : null;
    },
    async "tabs.query"({ info }) {
      const pattern = info?.url;
      return context.pages().filter(page => {
        if (!pattern) return true;
        const patterns = Array.isArray(pattern) ? pattern : [pattern];
        return patterns.some(p => matchUrlPattern(page.url(), p));
      }).map(page => ({ id: page.__yyxTabId, url: page.url() }));
    },
    async "tabs.update"({ id, props }) {
      const page = pageById(id);
      if (!page) throw new Error("标签页不存在");
      if (props.url) await page.goto(props.url, { waitUntil: "domcontentloaded" }).catch(() => {});
      if (props.active) await page.bringToFront().catch(() => {});
      return { id: Number(id), url: page.url() };
    },
    async "tabs.remove"({ id }) {
      const page = pageById(id);
      if (page) await page.close().catch(() => {});
      tabs.delete(Number(id));
    },
    async "tabs.sendMessage"({ id, message }) { return methods["runtime.sendMessage"]({ message, tabId: id }); },

    async "runtime.getURL"({ path }) {
      const clean = String(path).split("#")[0].split("?")[0];
      return new URL(clean, baseUrl).href + (String(path).includes("#") ? "#" + String(path).split("#")[1] : "");
    },
    async "runtime.sendMessage"({ message, tabId }) {
      // 进程内消息总线：erpConnection/queue 用它核对共享货源状态。
      const result = await dispatchMessage(message, tabId);
      return result;
    },

    async "alarms.create"({ name, info }) {
      const when = info?.when ?? now() + (info?.delayInMinutes ?? 0) * 60000;
      const delay = Math.max(0, when - now());
      const timer = setTimeout(() => {
        alarms.delete(name);
        fireAlarm(name);
      }, Math.min(delay, 2 ** 31 - 1));
      alarms.set(name, timer);
    },
    async "alarms.clear"({ name }) {
      const timer = alarms.get(name);
      if (timer) clearTimeout(timer);
      alarms.delete(name);
      return true;
    },
    async "alarms.getAll"() {
      return [...alarms.keys()].map(name => ({ name }));
    },

    async "downloads.download"({ url, filename }) {
      // base64 data URL 直接落盘；http URL 交给 Playwright 下载。
      return { filename, url };
    },
  };

  let messageHandler = null;
  let alarmHandler = null;
  function setMessageHandler(fn) { messageHandler = fn; }
  function setAlarmHandler(fn) { alarmHandler = fn; }
  async function dispatchMessage(message, tabId) {
    if (messageHandler) return messageHandler(message, tabId);
    return undefined;
  }
  async function fireAlarm(name) {
    if (alarmHandler) await alarmHandler({ name });
  }

  await loadState();

  async function bridge(method, args) {
    const fn = methods[method];
    if (!fn) throw new Error("未实现的宿主能力：" + method);
    return fn(args || {});
  }

  return {
    bridge, setMessageHandler, setAlarmHandler,
    getState: () => memory.local,
    setCurrentTab(id) { currentTabId = id; },
    getSyncStatus: () => ({ revision, error: syncError, enabled: !!stateApi }),
    pull: pullFromErp,
    async flush() {
      if (stateApi) {
        try { await pushToErp(); }
        catch (err) { syncError = String(err?.message || err); }
      }
      await writeDisk();
    },
  };
}

function matchUrlPattern(url, pattern) {
  if (pattern === "<all_urls>") return true;
  const p = String(pattern).replace(/\*/g, ".*").replace(/\?/g, "\\?");
  try { return new RegExp("^" + p + "$").test(url); } catch { return false; }
}
