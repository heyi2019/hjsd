// 命令桥：在面板页运行，接收 Node 宿主投递的命令，调用底层业务函数并回报进度/结果。
// 底层函数参数均为显式（payload + 回调），无需依赖 panel.js 的 DOM 表单。
import { syncProducts } from "./merchantSync.js";
import { collectProducts } from "./merchantCollection.js";
import { enqueue, execute, lookup, resolve } from "./queue.js";
import { findPost, verifyPublication } from "./postLookup.js";
import { limits } from "./publishLimits.js";
import { submitForm } from "./merchantLogin.js";

// 执行注入函数（自包含，无外部闭包），取首个 frame 的 result。
async function runInTab(tabId, fn, args = []) {
  const [reply] = await chrome.scripting.executeScript({ target: { tabId }, func: fn, args });
  return reply?.result;
}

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
    case "loginStatus": {
      // 已登录判据：存在 /panel 号库标签，或访问 /panel 不被踢回登录页。
      const panels = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/panel*" });
      if (panels.some(t => isPanelUrl(t.url))) return { merchant: true };
      const loginTabs = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/u/login*" });
      if (!loginTabs.length) {
        // 无标签时探测：开一个到 /panel，看是否停留。
        const probe = await chrome.tabs.create({ url: MERCHANT_ORIGIN + "/panel", active: false });
        await new Promise(done => setTimeout(done, 2500));
        const cur = await chrome.tabs.get(probe.id).catch(() => null);
        return { merchant: !!(cur && isPanelUrl(cur.url)) };
      }
      return { merchant: false };
    }
    case "sendSms": {
      // 在官网登录页代填手机号并点「发送验证码」；验证码由短信到用户手机，不经 ERP 存储。
      const phone = String(payload.phone || "").trim();
      if (!/^1\d{10}$/.test(phone)) throw new Error("请输入 11 位手机号。");
      let tab = (await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/u/login*" }))
        .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
      if (!tab) {
        tab = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/*" })
          .then(t => t.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0]);
        if (tab) await chrome.tabs.update(tab.id, { url: MERCHANT_ORIGIN + "/u/login", active: true });
        else tab = await chrome.tabs.create({ url: MERCHANT_ORIGIN + "/u/login", active: true });
      }
      let ready = false;
      for (let i = 0; i < 40 && !cancelled; i++) {
        await new Promise(done => setTimeout(done, 200));
        const cur = await chrome.tabs.get(tab.id).catch(() => null);
        if (cur && /\/u\/login/.test(cur.url)) { ready = true; break; }
      }
      if (!ready) throw new Error("官网登录页未打开，请检查网络连接。");
      const reply = await runInTab(tab.id, submitForm, [phone, "", false]);
      if (reply === "sms") return { sent: true, message: "已点击官网发送验证码，请查收短信。" };
      throw new Error(reply || "未找到官网短信登录表单，请检查页面。");
    }
    case "loginMerchant": {
      const phone = String(payload.phone || "").trim();
      const otp = String(payload.otp || "").trim();
      if (!/^1\d{10}$/.test(phone)) throw new Error("请输入 11 位手机号。");
      if (!/^\d{4,8}$/.test(otp)) throw new Error("请输入短信中的数字验证码。");
      const loginTabs = await chrome.tabs.query({ url: MERCHANT_ORIGIN + "/u/login*" });
      const tab = loginTabs.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
      if (!tab) throw new Error("请先在 ERP 点「发送验证码」打开官网登录页。");
      const reply = await runInTab(tab.id, submitForm, [phone, otp, true]);
      if (reply !== "login") throw new Error(reply || "登录表单已变化，请在官网核对。");
      for (let i = 0; i < 40 && !cancelled; i++) {
        await new Promise(done => setTimeout(done, 250));
        const cur = await chrome.tabs.get(tab.id).catch(() => null);
        if (cur && isPanelUrl(cur.url)) {
          await chrome.tabs.update(tab.id, { active: false });
          return { loggedIn: true, message: "登录成功，已停留号库页，可以采集了。" };
        }
      }
      throw new Error("官网尚未确认登录，请查看验证码或安全验证提示后重试。");
    }
    case "weiboQr": {
      // 微博官方二维码登录页；读取二维码 img 的 URL 回传前端展示，用户手机扫码。
      const WEIBO_LOGIN = "https://passport.weibo.com/sso/signin";
      let tab = (await chrome.tabs.query({ url: "https://passport.weibo.com/*" }))
        .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
      if (!tab) tab = await chrome.tabs.create({ url: WEIBO_LOGIN, active: true });
      // 等待二维码 img 出现。
      const readQr = () => {
        const img = document.querySelector('img[src*="qr.weibo.cn"], img[src*="qrcode"]');
        if (!img) return null;
        return { src: img.src, w: img.naturalWidth, h: img.naturalHeight };
      };
      let qr = null;
      for (let i = 0; i < 40 && !cancelled; i++) {
        await new Promise(done => setTimeout(done, 250));
        qr = await runInTab(tab.id, readQr).catch(() => null);
        if (qr?.src) break;
      }
      if (!qr?.src) throw new Error("微博二维码加载失败，请检查网络。");
      // 登录态判断：标签离开登录页即视为已登录。
      const cur = await chrome.tabs.get(tab.id).catch(() => null);
      const loggedIn = !!(cur && !/passport\.weibo\.com|weibo\.com\/newlogin/.test(cur.url));
      return { qrUrl: qr.src, loggedIn, tabId: tab.id };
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
