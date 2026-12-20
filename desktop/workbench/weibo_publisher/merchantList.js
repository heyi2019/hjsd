import { shelfStatus } from "./merchantSnapshot.js";
import { merchantTabs } from "./merchantLogin.js";

// 注入到列表和详情页的函数没有模块闭包，按同一白名单传入表头规则。
export const listedAtHeader = /^(?:商品|账号|货源)?(?:最近|最新|最后|本次)?上架(?:时间|日期)$/.source;

// 在后台同源页面和列表 iframe 中按表头读取白名单字段，不读登录资料或整行文本。
function readPage(previous, timeHeader, check) {
  if (location.origin !== "https://kejinlianmeng.com") return null;
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const warehouse = location.pathname === "/account/recycle_warehouse/index/kr";
  if (window !== top && (!warehouse || !window.frameElement || !visible(window.frameElement))) return null;
  if (!warehouse && !/^\/panel\/?$/.test(location.pathname)) return null;
  // 自动采集只接受可由地址恢复的筛选。比较时忽略页码，保留同名多选项及其顺序。
  const filters = url => {
    if (url.origin !== location.origin || url.pathname !== location.pathname || url.hash ||
        url.username || url.password || url.searchParams.getAll("page").length > 1) return "";
    const params = new URLSearchParams(url.search);
    params.delete("page");
    // 号库已验证的翻页参数只有 page，其他分页方式不能保证回到第一页。
    if ([...params.keys()].some(key => /^(?:page|p|offset|page_?(?:no|index|num)|cursor|current_?page)$/i.test(key)))
      return "";
    const controls = /^(?:limit|page_?size|per_?page|size|sort|order|order_?by|direction|_t?|timestamp|utm_.*)$/i;
    if (![...params].some(([key,val]) => key.trim() && val.trim() && !controls.test(key))) return "";
    params.sort();
    return params.toString();
  };
  if (check) {
    if (!warehouse || window === top) return null;
    const url = new URL(location.href);
    const current = filters(url);
    if (check.locate) return {warehouse:true,filters:current};
    if (!current || current !== check.filters) return {error:"号库筛选条件已变化，已停止自动采集。"};
    if (check.refresh) {
      const before = url.href;
      url.searchParams.delete("page");
      setTimeout(() => {
        if (location.href !== before || !visible(window.frameElement)) return;
        if (url.href === before) location.reload();
        else location.replace(url.href);
      },50);
      return {moving:true};
    }
    if ((url.searchParams.get("page") ?? "1") !== String(check.page))
      return {error:"号库页码已变化，已停止自动采集。"};
    if (document.readyState === "loading") return null;
  }
  const listedAt = new RegExp(timeHeader);
  const tableRows = () => {
    const containers = document.querySelectorAll(".el-table,.layui-table-view,.ant-table,.vxe-table,table");
    for (const box of containers) {
      if (!visible(box) || box.closest(".el-table__fixed,.el-table__fixed-right")) continue;
      const keys = [...box.querySelectorAll("thead tr:last-child th")].map(th =>
        visible(th) ? th.innerText.replace(/[\s：:()（）\/]/g,"").toLowerCase() : "");
      const index = pattern => keys.findIndex(name => pattern.test(name));
      const goods = index(/^(商品|货源|账号|游戏账号|寄售|联盟|平台|系统|同行|上架)?(编号|id|编码|货号)$|^商品号$/);
      const game = index(/^游戏(名称|类型|区服)?$|^所属游戏$/);
      const title = index(/^(账号|商品|游戏|货源)?(描述|详情|信息|简介|标题|名称|配置|资料|文案)$/);
      const camp = index(/^营地id$/);
      const time = index(listedAt);
      const original = index(/^(?:卖家|商品)?原价(?:元)?$/);
      const display = index(/^选号网展示价/);
      const discounted = warehouse ? index(/^商户提货价折扣后(?:元)?$/) : -1;
      const cost = discounted >= 0 ? discounted : index(/^商户提货价|^(成交价|底价|同行价|结算价|拿货价|批发价|提号价|合作价)(元|格)?$/);
      const status = index(/^(账号|商品|销售|上架|交易|寄售|库存|当前)?状态$/);
      if (goods < 0 || (game < 0 && title < 0)) continue;
      const rows = [];
      const identifiers = [];
      const body = box.querySelector(".el-table__body-wrapper,.layui-table-main,.ant-table-body,.vxe-table--body-wrapper") || box;
      for (const tr of body.querySelectorAll("tbody tr")) {
        if (!visible(tr) || tr.cells.length < keys.length) continue;
        const read = col => col < 0 ? "" : tr.cells[col]?.innerText.trim() || "";
        const id = read(goods).match(/^(?:编号[:：]?\s*)?(\d{4,18})(?:\s|$)/)?.[1];
        if (!id) continue;
        identifiers.push(id);
        // 下架、已售等行也交给同步逻辑，新增时再排除。
        const state = read(status).trim().slice(0,24);
        const trade = warehouse && status<0 && [...tr.querySelectorAll("button,a")].some(button=>
          visible(button) && button.innerText.trim()==="资金担保交易" && !button.matches(":disabled,.disabled,[aria-disabled=true]"));
        const money = col => (read(col).match(/^[￥¥]?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,2})?)\s*元?(?:\s*修改)?$/)?.[1] || "").replaceAll(",","");
        const link = tr.cells[title]?.querySelector("a[href]");
        const detail = location.origin + "/account/recycle_warehouse/kr_detail/" + id;
        rows.push({goods:id, status:state || (trade?"在售":""), game:read(game).split("\n")[0].slice(0,48),
          listedAt:tr.cells.length === keys.length && visible(tr.cells[time]) ? read(time).slice(0,48) : "",
          camp:read(camp).match(/^\d{4,18}$/)?.[0] || "",
          original:money(original), discounted:discounted>=0, display:money(display),
          cost:discounted<0 ? money(cost) : (read(cost).match(/^[￥¥]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*元?$/)?.[1] || "").replaceAll(",",""),
          warehouse, detail:warehouse && link?.href === detail ? detail : "",
          title:warehouse ? (link?.title || link?.innerText || "").trim().slice(0,5000) : ""});
      }
      if (identifiers.length) return {rows,signature:identifiers.join(",")};
      if (warehouse && body.querySelector("tbody") && document.readyState==="complete" &&
          (!body.querySelector("tbody tr") || /暂无数据|没有记录|暂无记录|无相关商品/.test(body.innerText)))
        return {rows,signature:"empty"};
    }
    return null;
  };
  const first = tableRows();
  if (!first) return null;
  if (!previous) return first;
  if (first.signature !== previous) return {error:"后台列表已变化，请重新采集。"};
  const buttons = [...document.querySelectorAll('.btn-next,.layui-laypage-next,.ant-pagination-next,[aria-label="下一页"],a,button')]
    .filter(el => visible(el) && (el.matches('.btn-next,.layui-laypage-next,.ant-pagination-next,[aria-label="下一页"]') || el.innerText.trim()==="下一页"));
  const next = buttons.filter(el => !buttons.some(parent => parent !== el && parent.contains(el)));
  if (next.length > 1) return {error:"找到多个翻页入口，已停止。"};
  if (!next.length || next[0].matches(':disabled,.disabled,.layui-disabled,.ant-pagination-disabled,[aria-disabled=true]')) return {end:true};
  if (warehouse) {
    const url = new URL(next[0].href || location.href);
    if (check && filters(url) !== check.filters) return {error:"下一页的筛选条件不一致，已停止自动采集。"};
    if (url.origin !== location.origin || url.pathname !== location.pathname ||
        Number(url.searchParams.get("page")) !== Number(new URL(location.href).searchParams.get("page") || 1)+1)
      return {error:"下一页链接异常，已停止。"};
  }
  if (warehouse) {
    // 等脚本结果返回后再翻页，避免 iframe 被销毁导致回执丢失。
    setTimeout(()=>next[0].click(),50);
  } else next[0].click();
  return {moving:true};
}

async function advance(tabId, frame, previous, stopped, check) {
  const run = (target, signature, guard) => chrome.scripting.executeScript({target,func:readPage,args:[signature,listedAtHeader,guard]});
  const [reply] = await run({tabId,documentIds:[frame.documentId]},previous,check);
  if (!reply?.result?.moving) return reply;
  const expected = check && {filters:check.filters, page:check.refresh ? 1 : check.page+1};
  // 后台分页会替换整份 iframe 文档，下一页须重新取得 documentId。
  for (let i=0; i<60 && !stopped(); i++) {
    await new Promise(done => setTimeout(done,200));
    const [page] = await run({tabId,frameIds:[frame.frameId]},"",expected).catch(()=>[]);
    if (check && (!page?.documentId || page.documentId === frame.documentId)) continue;
    if (page?.result?.error) return page;
    if (page?.result?.signature && page.result.signature !== previous) return page;
  }
  return {result:{error:check ? "号库未按预期加载，请检查筛选和登录状态。" : "翻页后列表未更新，已停止。"}};
}

export async function scanMerchant(source, pages, stopped, onPage, options={}) {
  const fresh = options.fresh === true;
  const tabs = await merchantTabs("/panel");
  if (!tabs.length) throw new Error("请先登录氪金联盟，在后台打开并筛选账号列表。");
  if (fresh && (tabs.length !== 1 || !/^\/panel\/?$/.test(new URL(tabs[0].url).pathname)))
    throw new Error("自动采集需要唯一的氪金联盟后台。");
  const tab = tabs.find(t => t.id === source) || (tabs.length === 1 && tabs[0]);
  if (!tab) throw new Error("检测到多个后台，请重新登录氪金联盟后再采集。");
  let matches = [];
  for (let i=0; i<40 && !stopped(); i++) {
    matches = (await chrome.scripting.executeScript({
      target:{tabId:tab.id,allFrames:true},func:readPage,args:["",listedAtHeader,fresh ? {locate:true} : null],
    })).filter(entry => fresh ? entry.result?.warehouse : entry.result?.signature);
    if (matches.length) break;
    await new Promise(done => setTimeout(done,200));
  }
  if (stopped()) return;
  if (matches.length !== 1) throw new Error("未识别到唯一的账号列表，请检查商品编号列和当前筛选。");
  const seen = new Set();
  let frame = matches[0];
  const filters = frame.result.filters;
  if (fresh) {
    if (!filters) throw new Error("未识别到可恢复的号库筛选条件，请先在后台筛选。");
    if (stopped()) return;
    frame = await advance(tab.id,frame,"",stopped,{filters,refresh:true});
  }
  for (let i=0; i<pages && !stopped(); i++) {
    const result = frame?.result;
    if (result?.end) break;
    if (!result?.signature || seen.has(result.signature)) throw new Error(result?.error || "翻页结果重复或页面已刷新。");
    seen.add(result.signature);
    for (const row of result.rows) {
      row.shelfStatus = shelfStatus(row.status);
      if (!row.shelfStatus && /售出|已售|下架|锁定|交易中|待审核|失效|已撤|停售|冻结/.test(row.status))
        row.restricted = true;
      delete row.status;
    }
    await onPage(result.rows,i+1);
    if (!result.rows.length) break;
    if (i+1 === pages || stopped()) break;
    frame = await advance(tab.id,frame,result.signature,stopped,fresh ? {filters,page:i+1} : null);
  }
}
