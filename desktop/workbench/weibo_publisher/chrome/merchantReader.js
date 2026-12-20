import { collectionFilter } from "./collectionFilters.js";
import { readDetails } from "./merchantDetails.js";
import { photos } from "./merchantPhotos.js";

// 每个 ERP 文档只保留最近一页的截图来源，调用方不能自行提供下载地址。
const sources = new Map();
const warehouse = "https://kejinlianmeng.com/account/recycle_warehouse/index/kr?game_id=1";
const origins = new Set(["http://127.0.0.1:5188", "http://localhost:5188"]);

function readWarehouse(expected) {
  if (location.href !== expected || document.readyState !== "complete") return null;
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  for (const table of document.querySelectorAll(".el-table,.layui-table-view,.ant-table,.vxe-table,table")) {
    if (!visible(table) || table.closest(".el-table__fixed,.el-table__fixed-right")) continue;
    const keys = [...table.querySelectorAll("thead tr:last-child th")].map(th =>
      visible(th) ? th.innerText.replace(/[\s：:()（）/]/g, "").toLowerCase() : "");
    const index = re => keys.findIndex(v => re.test(v));
    const id = index(/^(商品|货源|账号|游戏账号|寄售|联盟|平台|系统|同行|上架)?(编号|id|编码|货号)$|^商品号$/);
    const price = index(/^(商户提货价折扣后|折后提货价)(元)?$/);
    const status = index(/^(账号|商品|销售|上架|交易|寄售|库存|当前)?状态$/);
    const game = index(/^游戏(名称|类型|区服)?$|^所属游戏$/);
    const title = index(/^(账号|商品|游戏|货源)?(描述|详情|信息|简介|标题|名称|配置|资料|文案)$/);
    const camp = index(/^(王者)?营地(数字)?id$/);
    const original = index(/^(卖家|商品)?原价(元)?$/);
    const display = index(/^选号网展示价/);
    const listed = index(/^(商品|账号|货源)?(最近|最新|最后|本次)?上架(时间|日期)$/);
    if (id < 0 || price < 0) continue;
    const body = table.querySelector(".el-table__body-wrapper,.layui-table-main,.ant-table-body,.vxe-table--body-wrapper") || table;
    const items = [];
    for (const row of body.querySelectorAll("tbody tr")) {
      if (!visible(row) || row.cells.length !== keys.length) continue;
      const value = i => row.cells[i]?.innerText.trim() || "";
      if (game >= 0 && !value(game).startsWith("王者荣耀")) continue;
      const active = status >= 0 ? /^(在售中?|已上架|上架中?|出售中|销售中|可提号|可交易|正常在售)$/.test(value(status))
        : [...row.querySelectorAll("button,a")].some(el => visible(el) && el.innerText.trim() === "资金担保交易" &&
          !el.matches(":disabled,.disabled,[aria-disabled=true]"));
      const goods = value(id).match(/^(?:编号[:：]?\s*)?(\d{4,18})(?:\s|$)/)?.[1];
      const amount = col => {
        const text = value(col).match(/^[￥¥]?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,2})?)\s*元?\s*(?:修改)?$/)?.[1]?.replaceAll(",", "");
        return text && /[1-9]/.test(text) ? text : undefined;
      };
      const cost = amount(price);
      if (!active || !goods || !cost) continue;
      const link = row.cells[title]?.querySelector("a[href]");
      if (link && link.href !== location.origin + "/account/recycle_warehouse/kr_detail/" + goods) continue;
      items.push({ goods, cost, original: amount(original), display: amount(display),
        game: value(game).split("\n")[0].slice(0, 48) || "王者荣耀",
        camp: value(camp).match(/^\d{4,18}$/)?.[0],
        listedAt: value(listed).match(/^[0-9年月日时分秒T\s\-/:.]{1,48}$/)?.[0],
        title: (link?.title || link?.innerText || value(title)).trim().slice(0, 5000) });
    }
    if (body.querySelector("tbody tr")) {
      const next = [...document.querySelectorAll("a[href]")].some(a => visible(a) &&
        (a.matches(".layui-laypage-next,.btn-next,[aria-label=下一页]") || a.innerText.trim() === "下一页") &&
        a.href === expected.split("&page=")[0] + "&page=" + (Number(new URL(expected).searchParams.get("page") || 1) + 1));
      return { items, next };
    }
  }
  return null;
}

// 仅在本次新开的号库页使用官网搜索，不操作用户已有标签页或交易按钮。
function searchGoods(expected, goods) {
  if (location.href !== expected || !/^\d{4,18}$/.test(goods)) return false;
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const inputs = [...document.querySelectorAll('input[placeholder="商品编号"]')].filter(visible);
  const buttons = [...document.querySelectorAll('button, input[type="submit"], .layui-btn, [role="button"]')]
    .filter(el => visible(el) && (el.innerText || el.value || "").replace(/^[\s\uE000-\uF8FF]+/, "").trim() === "搜索");
  if (inputs.length !== 1 || buttons.length !== 1) return false;
  const [input] = inputs;
  const [button] = buttons;
  if (input.disabled || input.readOnly || input.value || button.matches(":disabled,[aria-disabled=true]") ||
      button.closest("table") || (input.form && input.form !== button.closest("form"))) return false;
  input.value = goods;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  if (input.value !== goods) return false;
  button.click();
  return true;
}

async function collect({ page, filters, at, goods }, sender) {
  if (goods !== undefined && (!Array.isArray(goods) || !goods.length || goods.length > 1000 ||
      goods.some(id => typeof id !== "string" || !/^\d{4,18}$/.test(id)))) return { error: "request" };
  const targets = goods && new Set(goods);
  if (!Number.isInteger(page) || page < 1 || page > 10 || !Number.isSafeInteger(at)) return { error: "request" };
  const filter = collectionFilter(filters, at);
  const url = page === 1 ? warehouse : warehouse + "&page=" + page;
  const key = sender.documentId;
  sources.delete(key);
  const tab = await chrome.tabs.create({ url, active: false });
  const single = page === 1 && goods?.length === 1 ? goods[0] : null;
  let searching = false;
  let resultUrl = url;
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 300));
      const current = await chrome.tabs.get(tab.id);
      if (current.status !== "complete") continue;
      if (current.url !== url) {
        const result = new URL(current.url);
        if (!searching || result.origin + result.pathname !== warehouse.split("?")[0] ||
            result.searchParams.get("game_id") !== "1") return { error: "login" };
        resultUrl = current.url;
      }
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: readWarehouse, args: [current.url],
      });
      if (!frame.result) continue;
      const { items, next } = frame.result;
      if (items.length > 100) return { error: "limit" };
      if (single && !items.some(row => row.goods === single)) {
        if (!searching) {
          const [search] = await chrome.scripting.executeScript({
            target: { tabId: tab.id }, func: searchGoods, args: [url, single],
          });
          searching = search.result === true;
          if (searching) continue;
        } else if (attempt < 39) continue;
      }
      const rows = items.filter(row => {
        if (targets && !targets.has(row.goods)) return false;
        const reason = filter({ ...row, warehouse: true, discounted: true });
        return !reason || reason === "unknown";
      });
      const [detail] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: readDetails, args: [current.url, rows],
      });
      if (!detail?.result || detail.result.error) return { error: detail?.result?.error || "failed" };
      const batch = crypto.randomUUID();
      const byGoods = new Map();
      const selected = [];
      for (const { row, urls } of detail.result.items) {
        if (filter({ ...row, warehouse: true, discounted: true }) || byGoods.has(row.goods)) continue;
        byGoods.set(row.goods, urls);
        selected.push(row);
      }
      for (const [id, data] of sources) if (data.expires < Date.now()) sources.delete(id);
      sources.set(key, { batch, byGoods, expires: Date.now() + 600000 });
      return { items: selected, batch, next: !searching && next, skipped: rows.length - detail.result.items.length };
    }
    return searching ? { items: [], batch: crypto.randomUUID(), next: false } : { error: "empty" };
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current && !current.active && !current.pendingUrl &&
        (current.url === url || current.url === resultUrl || current.url?.startsWith("https://kejinlianmeng.com/u/login"))) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

// 仅读取当前用户资料中最近使用的官网页面标记，不新建标签、不访问商品或登录凭据。
async function merchantStatus() {
  const tabs = await chrome.tabs.query({ url: "https://kejinlianmeng.com/*", status: "complete" });
  const tab = tabs.filter(t => !t.discarded && /^\/(panel|u\/login)\/?$/.test(new URL(t.url).pathname))
    .sort((a, b) => b.lastAccessed - a.lastAccessed)[0];
  if (!tab) return "unknown";
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      if (location.origin !== "https://kejinlianmeng.com") return "unknown";
      if (document.querySelector(".Login__protocol") || /^\/u\/login\/?$/.test(location.pathname)) return "login";
      if (/^\/panel\/?$/.test(location.pathname) && (document.querySelector("iframe.admin-iframe") ||
          [...document.links].some(link => link.textContent.trim() === "号库提号"))) return "panel";
      return "unknown";
    },
  });
  return frame?.result || "unknown";
}

let busy = false;
chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (!origins.has(sender.origin) || sender.frameId !== 0) return false;
  if (message === "connection-status") {
    merchantStatus().catch(() => "unknown").then(merchant => respond({ connected: true, merchant, version: 2 }));
    return true;
  }
  if (message?.action === "wangzhe-photos") {
    const data = sources.get(sender.documentId);
    const urls = data?.byGoods.get(message.goods);
    if (!urls || data.batch !== message.batch || Date.now() >= data.expires) {
      respond({ error: "expired" });
      return false;
    }
    data.byGoods.delete(message.goods);
    photos(urls).then(respond, () => respond({ error: "photo" }));
    return true;
  }
  if (message?.action !== "wangzhe-page" || !sender.documentId) return false;
  if (busy) { respond({ error: "busy" }); return false; }
  busy = true;
  collect(message, sender).then(respond, () => respond({ error: "failed" })).finally(() => { busy = false; });
  return true;
});
