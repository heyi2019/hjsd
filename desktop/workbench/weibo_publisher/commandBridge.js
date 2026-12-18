// 命令桥：在面板页运行，接收 Node 宿主投递的命令，调用底层业务函数并回报进度/结果。
// 底层函数参数均为显式（payload + 回调），无需依赖 panel.js 的 DOM 表单。
import { syncProducts } from "./merchantSync.js";
import { collectProducts } from "./merchantCollection.js";
import { enqueue, execute, lookup, resolve } from "./queue.js";
import { findPost, verifyPublication } from "./postLookup.js";
import { limits } from "./publishLimits.js";

let cancelled = false;
const notice = (report, message) => { if (message) report({ message: String(message).slice(0, 300) }); };

// 采集前置：确保执行器浏览器里有氪金联盟 /panel 号库标签（scanMerchant 的硬要求）。
// 复用已有标签导航过去，不新开窗口；已登录则停留 /panel，未登录则被 302 到 /u/login。
const MERCHANT_ORIGIN = "https://kejinlianmeng.com";
const isPanelUrl = url => { try { const u = new URL(url); return u.origin === MERCHANT_ORIGIN && /^\/panel\/?$/.test(u.pathname); } catch { return false; } };
async function ensurePanelTab(noticeFn) {
  const all = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/*" });
  if (all.some(t => isPanelUrl(t.url))) return true; // 已有 /panel 标签
  let tab;
  if (all.length) {
    // 复用最近访问的标签导航到 /panel（不新开窗口）。
    tab = [...all].sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
    await chrome.tabs.update(tab.id, { url: MERCHANT_ORIGIN + "/panel", active: true });
  } else {
    // 尚无氪金联盟标签：首次打开号库（同一执行器窗口内，不弹独立应用）。
    noticeFn?.("正在打开氪金联盟号库…");
    tab = await chrome.tabs.create({ url: MERCHANT_ORIGIN + "/panel", active: true });
  }
  let lastUrl = "";
  for (let i = 0; i < 40 && !cancelled; i++) {
    await new Promise(done => setTimeout(done, 200));
    const cur = await chrome.tabs.get(tab.id).catch(() => null);
    lastUrl = cur?.url || lastUrl;
    if (cur && isPanelUrl(cur.url)) return true;        // 已登录，停留 /panel
    if (cur && /\/u\/login/.test(cur.url)) break;         // 未登录，被踢到登录页
  }
  const hint = "氪金联盟未登录：请在打开的标签用手机号完成登录，停留号库列表后回到 ERP 重新点采集。";
  noticeFn?.(hint);
  ensurePanelTab.lastUrl = lastUrl;
  throw new Error(hint);
}

async function dispatch(action, payload, report) {
  const stopped = () => cancelled;
  const progress = (done, total, message) => report({ done, total, ...(message ? { message } : {}) });

  switch (action) {
    case "syncPrice": {
      const pages = Number(payload.pages) || 1;
      await syncProducts({ pages, stopped, notice: m => notice(report, m) });
      const { collected = [] } = await chrome.storage.local.get("collected");
      return { synced: collected.length };
    }
    case "collect": {
      const notify = m => notice(report, m);
      const source = payload.source || "merchant";
      if (source === "merchant") await ensurePanelTab(notify);
      const result = await collectProducts({
        source,
        pages: Number(payload.pages) || 1,
        filters: payload.filters || {},
        markup: payload.markup,
        topics: payload.topics || "",
        batch: !!payload.batch, existing: !!payload.existing, fresh: !!payload.fresh,
        stopped,
        notice: notify,
        render: s => progress(s.done ?? 0, s.total ?? 0),
      });
      return result || {};
    }
    case "enqueue": {
      const { draft, urls, images, archive } = payload;
      const added = await enqueue(draft, urls, images, archive);
      return { added };
    }
    case "publish": {
      const policy = limits(String(payload.interval ?? "60"), String(payload.daily ?? "10"));
      const rows = await execute(!!payload.preview, stopped, () => {}, policy,
        m => notice(report, m), payload.scheduled || null);
      return { rows };
    }
    case "lookup": {
      const found = await lookup(payload.id);
      return { found };
    }
    case "resolve": {
      const result = await resolve(payload.id, payload.choice, payload.postUrl || "");
      return { result };
    }
    case "openLogin": {
      // 唯一需要人工介入的动作：打开第三方页面供登录/筛选，登录态留在浏览器配置。
      // 复用已打开的第三方标签（不新开窗口）；目标为 /panel——未登录会自动跳登录页，
      // 登录并筛选后停留在此标签，采集的 merchantTabs("/panel") 才能命中。
      const platform = payload.platform === "weibo" ? "weibo" : "merchant";
      const origin = platform === "weibo" ? "https://weibo.com" : "https://kejinlianmeng.com";
      const url = platform === "weibo" ? "https://weibo.com/" : "https://kejinlianmeng.com/panel";
      const existing = (await chrome.tabs.query({ url: origin + "/*" }))
        .sort((a, b) => (a.id ?? 0) - (b.id ?? 0))[0];
      const tab = existing
        ? await chrome.tabs.update(existing.id, { url, active: true })
        : await chrome.tabs.create({ url, active: true });
      return { platform, url: tab.url || url, tabId: tab.id, reused: !!existing };
    }
    case "findPost": {
      const { jobs = [] } = await chrome.storage.local.get("jobs");
      const job = jobs.find(j => j.id === payload.id);
      if (!job) return { found: null };
      return { found: await findPost(job) };
    }
    case "verifyPublication": {
      const { jobs = [] } = await chrome.storage.local.get("jobs");
      const job = jobs.find(j => j.id === payload.id);
      if (!job) return { verified: null };
      return { verified: await verifyPublication(job, new URL(job.url).pathname, stopped) };
    }
    default:
      throw new Error("不支持的命令：" + action);
  }
}

// 宿主通过 window.__yyxCommand(command) 投递；返回 {ok, result, error}。
window.__yyxCommand = async command => {
  cancelled = false;
  const report = progress => window.__yyxReport?.(command.id, progress);
  try {
    const result = await dispatch(command.action, command.payload || {}, report);
    return { ok: true, result: result ?? {} };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 500) };
  }
};

window.__yyxCancel = () => { cancelled = true; };
