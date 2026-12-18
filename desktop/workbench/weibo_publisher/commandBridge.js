// 命令桥：在面板页运行，接收 Node 宿主投递的命令，调用底层业务函数并回报进度/结果。
// 底层函数参数均为显式（payload + 回调），无需依赖 panel.js 的 DOM 表单。
import { syncProducts } from "./merchantSync.js";
import { collectProducts } from "./merchantCollection.js";
import { enqueue, execute, lookup, resolve } from "./queue.js";
import { findPost, verifyPublication } from "./postLookup.js";
import { limits } from "./publishLimits.js";

let cancelled = false;
const notice = (report, message) => { if (message) report({ message: String(message).slice(0, 300) }); };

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
      const result = await collectProducts({
        source: payload.source || "merchant",
        pages: Number(payload.pages) || 1,
        filters: payload.filters || {},
        markup: payload.markup,
        topics: payload.topics || "",
        batch: !!payload.batch, existing: !!payload.existing, fresh: !!payload.fresh,
        stopped,
        notice: m => notice(report, m),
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
      // 唯一需要「跳出去」的动作：打开第三方登录页供人工登录，登录态留在浏览器配置。
      const platform = payload.platform === "weibo" ? "weibo" : "merchant";
      const url = platform === "weibo"
        ? "https://weibo.com/"
        : "https://kejinlianmeng.com/u/login";
      const tab = await chrome.tabs.create({ url, active: true });
      return { platform, url, tabId: tab.id };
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
