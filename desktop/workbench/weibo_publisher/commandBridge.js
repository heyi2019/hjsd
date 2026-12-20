// 命令桥：在面板页运行，接收 ERP 后端投递的命令，调用底层业务函数并回报进度/结果。
// 底层函数参数均为显式（payload + 回调），无需依赖 panel.js 的 DOM 表单。
import { syncProducts } from "./merchantSync.js";
import { collectProducts } from "./merchantCollection.js";
import { enqueue, execute, lookup, resolve } from "./queue.js";
import { findPost, verifyPublication } from "./postLookup.js";
import { limits } from "./publishLimits.js";
import { collage } from "./collage.js";
import { description } from "./materials.js";
import { listingDescription } from "./listingDescription.js";

let cancelled = false;
const notice = (report, message) => { if (message) report({ message: String(message).slice(0, 300) }); };

// 采集前置：确保浏览器里有氪金联盟 /panel 号库标签（scanMerchant 的硬要求）。
// 复用已有标签导航过去，不新开窗口；已登录则停留 /panel，未登录则被 302 到 /u/login。
const MERCHANT_ORIGIN = "https://kejinlianmeng.com";
const isPanelUrl = url => { try { const u = new URL(url); return u.origin === MERCHANT_ORIGIN && /^\/panel\/?$/.test(u.pathname); } catch { return false; } };
async function ensurePanelTab(noticeFn) {
  const all = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/*" });
  // 每次从号库入口重新加载，避免沿用上一位成员翻到的页码。
  let tab;
  if (all.length) {
    // 复用最近访问的标签导航到 /panel（不新开窗口）。
    tab = all.find(t => isPanelUrl(t.url)) || [...all].sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
    await chrome.tabs.update(tab.id, { url: MERCHANT_ORIGIN + "/panel", active: true });
  } else {
    // 尚无氪金联盟标签：首次打开号库（同一浏览器窗口内，不弹独立应用）。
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
  const hint = "氪金联盟未登录：请在 ERP 登录氪金联盟后重新采集。";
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
      await ensurePanelTab(m => notice(report, m));
      await syncProducts({ pages, stopped, notice: m => notice(report, m) });
      const { collected = [] } = await chrome.storage.local.get("collected");
      return { synced: collected.length };
    }
    case "collect": {
      if (payload.batch) throw new Error("请先完成批量审核，再将已通过商品入队。");
      const notify = m => notice(report, m);
      const source = payload.source || "merchant";
      if (!payload.existing && source === "merchant") await ensurePanelTab(notify);
      const result = await collectProducts({
        source,
        pages: Number(payload.pages) || 1,
        filters: payload.filters || {},
        markup: payload.markup,
        topics: payload.topics || "",
        batch: false, existing: !!payload.existing, fresh: !!payload.fresh,
        stopped,
        notice: notify,
        render: s => progress(s.done ?? 0, s.total ?? 0),
      });
      if (payload.fresh) await chrome.storage.local.set({ collectionReport: result });
      return { message: result };
    }
    case "enqueue": {
      const { draft, urls, images, archive } = payload;
      const added = await enqueue(draft, urls, images, archive);
      return { added };
    }
    case "collage": {
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (!items.length || items.length > 20) throw new Error("请选择 1 至 20 张配图。");
      return { image: await collage(items) };
    }
    case "generateCopy": {
      // 文案生成：短版 description / 长版 listingDescription，返回文本供前端显示。
      const { code, price, facts, key, long } = payload;
      if (!facts) throw new Error("请先填写公开资料。");
      if (long) {
        const { descriptionLibrary } = await chrome.storage.local.get("descriptionLibrary");
        const result = await listingDescription({ code, price, facts, key }, descriptionLibrary?.samples || []);
        return { copy: result.copy, source: "长版" };
      }
      const copy = await description({ code, price, facts, key });
      return { copy, source: "短版" };
    }
    case "publish": {
      if (!payload.preview && payload.confirmed !== true) throw new Error("请先在 ERP 确认发布。");
      const policy = limits(String(payload.interval ?? "60"), String(payload.daily ?? "10"));
      const rows = await execute(!!payload.preview, stopped, () => {}, policy,
        m => notice(report, m), null, payload.confirmed === true);
      if (payload.preview && !rows.startsWith("已预填")) throw new Error(rows);
      return { message: rows };
    }
    case "lookup": {
      const found = await lookup(payload.id);
      return { found };
    }
    case "resolve": {
      const result = await resolve(payload.id, payload.choice, payload.postUrl || "");
      return { result };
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
