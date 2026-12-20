import { isGameScreen } from "./chrome/gameScreen.js";
import { merchantTabs, waitForPage } from "./merchantLogin.js";
import { listedAtHeader } from "./merchantList.js";

export class MerchantLoginError extends Error {
  constructor(message = "氪金联盟需要重新登录，请登录后打开并筛选号库。") {
    super(message);
  }
}

const statusHeader = /^(?:商品|账号|销售|上架|交易|寄售|库存|当前)?状态$/;
const shortStatus = /^[\u4e00-\u9fff]{1,12}$/;
const metadataError = (code,message) => Object.assign(new Error(message),{code});

// 可以在已打开后台的隔离环境中执行。只返回白名单字段，不把源 HTML 带出页面。
async function querySnapshot({url,goods,camp,timeKey,statusKey,statusValue}) {
  const sameSite = location.origin === "https://kejinlianmeng.com";
  if (!sameSite && location.protocol !== "chrome-extension:")
    return {error:"号库后台地址已变化，请重新打开。"};
  let html;
  try {
    const response = await fetch(url,{method:"GET",credentials:sameSite ? "same-origin" : "include",
      mode:sameSite ? "same-origin" : "cors",redirect:"manual",cache:"no-store",
      referrerPolicy:"no-referrer",signal:AbortSignal.timeout(15000)});
    // manual 模式不跟随跳转，浏览器也不会暴露其目的地。先中止本轮并提示核对登录。
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400))
      return {loginRequired:true,message:"号库详情发生跳转，请核对氪金联盟登录状态。"};
    if (response.status === 401 || response.status === 403) return {loginRequired:true};
    if (response.status !== 200) return {error:"读取号库详情失败，HTTP "+response.status+"。"};
    if (response.url !== url || response.redirected)
      return {code:"IDENTITY_MISMATCH",error:"号库详情地址与商品编号不一致。"};
    if (!/^text\/html(?:;|$)/i.test(response.headers.get("content-type") || ""))
      return {error:"号库详情返回格式异常。"};
    html = await response.text();
  } catch (error) {
    return {error:error.name==="TimeoutError" ? "读取号库详情超时。" : "无法读取号库详情，请检查连接。"};
  }

  // template 中的节点不挂接页面，不执行源站脚本，也不加载图片或子页面。
  const template = document.createElement("template");
  template.innerHTML = html;
  const doc = template.content;
  for (const el of doc.querySelectorAll("[hidden],[aria-hidden=true],.layui-hide,.hidden,[style]")) {
    if (el.matches("[hidden],[aria-hidden=true],.layui-hide,.hidden") ||
        el.style.display === "none" || el.style.visibility === "hidden") {
      // 保留隐藏单元格的位置，不将右侧无关值错当价格或状态。
      if (el.matches("td,th")) el.replaceChildren();
      else el.remove();
    }
  }
  const title = doc.querySelector("title")?.textContent || "";
  if (/登录/.test(title) || doc.querySelector("form.login,form .Login__protocol,form input[type=password],form[action*='/login']"))
    return {loginRequired:true};
  const unavailable = {code:"NO_METADATA",error:"详情未提供可核实的价格、上架时间或商品状态。"};
  if ([...doc.querySelectorAll("title,h1,h2,h3")].some(el => /\b404\b|not found|页面不存在/i.test(el.textContent)))
    return unavailable;
  for (const el of doc.querySelectorAll("script,style,noscript,title,iframe,button,input,select,textarea")) el.remove();
  const snapshot = {};
  let conflict = false;
  function keep(field,value) {
    if (!value) return;
    if (snapshot[field] && snapshot[field] !== value) conflict = true;
    snapshot[field] = value;
  }
  function price(text) {
    const amount = text.match(/^[￥¥]?\s*((?:\d{1,3}(?:,\d{3}){1,2}|\d{1,9})(?:\.\d{1,2})?)\s*元?$/)?.[1]?.replaceAll(",","");
    return amount && /[1-9]/.test(amount) ? amount : "";
  }
  const timeHeader = new RegExp(timeKey);
  const statusHeader = new RegExp(statusKey);
  const shortStatus = new RegExp(statusValue);
  for (const tr of doc.querySelectorAll("table tr")) {
    if (tr.cells.length < 2 || tr.querySelector("table")) continue;
    const key = tr.cells[0].textContent.replace(/[\s：:()（）\/]/g,"");
    const value = () => tr.cells[1].textContent.trim();
    if (/^(?:商品|货源)(?:编号|ID|编码)$/i.test(key) && value() !== goods)
      return {code:"IDENTITY_MISMATCH",error:"商品编号不一致，已停止同步。"};
    if (camp && /^(?:王者)?营地(?:数字)?ID$/i.test(key) && value() !== camp)
      return {code:"IDENTITY_MISMATCH",error:"营地 ID 不一致，已停止同步。"};
    if (tr.cells.length !== 2) continue;
    if (/^(?:卖家|商品)?原价(?:元)?$/.test(key)) keep("original",price(value()));
    if (/^(?:商户提货价折扣?后|(?:商户)?折后提货价)(?:元)?$/.test(key)) keep("cost",price(value()));
    if (/^(?:选号网)?展示价(?:原价溢价后)?(?:元)?$/.test(key)) keep("display",price(value()));
    if (timeHeader.test(key) && /^[0-9年月日时分秒T\s\-/:.]{1,48}$/.test(value())) keep("listedAt",value());
    if (statusHeader.test(key) && shortStatus.test(value())) keep("status",value());
  }
  // 仅接受独立的明确提示，忽略表格描述、操作链接以及含条件或推测的句子。
  const messages = [...doc.childNodes].filter(node => node.nodeType === Node.TEXT_NODE);
  for (const el of doc.querySelectorAll("main,h1,h2,h3,p,div,[role=alert]")) {
    if (!el.closest("table,a,form,[role=button],[class*=desc]") &&
        (!el.childElementCount || el.querySelector(":scope > :is(strong,span):only-child"))) messages.push(el);
  }
  for (const node of messages) {
    const match = node.textContent.trim().match(/^(?:该|此|本)?商品\s*(已下架|已售出)[。！!]?$/);
    if (match) keep("status",match[1]);
  }
  if (conflict) return {code:"CONFLICTING_METADATA",error:"号库详情存在冲突信息，请核对原商品。"};
  return Object.keys(snapshot).length ? {snapshot} : unavailable;
}

export async function readMerchantSnapshot(row) {
  const url = "https://kejinlianmeng.com/account/recycle_warehouse/kr_detail/"+row.goods;
  if (row.warehouse !== true || typeof row.goods !== "string" || !/^\d{4,18}$/.test(row.goods) ||
      (row.game && !/^王者荣耀(?:$|[\s/])/.test(row.game)) || (row.detail && row.detail !== url))
    throw metadataError("IDENTITY_MISMATCH","仅支持编号与详情地址相符的王者荣耀号库商品。");
  const args = {url,goods:row.goods,camp:row.camp || "",timeKey:listedAtHeader,
    statusKey:statusHeader.source,statusValue:shortStatus.source};
  // 优先在同源后台使用现有会话。没有打开后台时，扩展页仍可查询浏览器允许访问的详情。
  const tab = (await merchantTabs("/panel")).find(t => /^\/panel\/?$/.test(new URL(t.url).pathname));
  let result;
  if (tab) {
    const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:querySnapshot,args:[args]});
    result = entry?.result;
  } else result = await querySnapshot(args);
  if (result?.loginRequired) throw new MerchantLoginError(result.message);
  if (!result?.snapshot) throw metadataError(result?.code,result?.error || "读取号库详情失败。");
  return result.snapshot;
}

// 只从商品详情的游戏截图行取图，避免混入首图、实名或个人主页截图。
async function readDetail({goods, camp, warehouse, detail}, timeHeader, statusKey, statusValue) {
  if (warehouse) {
    if (/^\/(?:u\/)?login\/?$/i.test(location.pathname)) return {loginRequired:true};
    if (location.href !== detail) return {error:"商品详情跳转，请检查登录状态。"};
    const rows = [...document.querySelectorAll("table tr")];
    const value = key => rows.find(r => r.cells[0]?.innerText.trim() === key)?.cells[1];
    const number = value("商品编号")?.innerText.trim();
    if (number && number !== goods) return {error:"商品编号不一致，已停止读取。"};
    const id = value("王者营地数字ID")?.innerText.trim();
    if (camp && id && id !== camp) return {error:"营地 ID 不一致，已停止读取。"};
    const area = value("游戏截图");
    // 登录页也可能保留原详情地址。只判断页面标记，不读取表单数据。
    if (!area && (/登录/.test(document.title) || document.querySelector("form .Login__protocol,form input[type=password],form[action*='/login']")))
      return {loginRequired:true};
    if (!area) return {error:"详情缺少游戏截图，可能已下架。"};
    const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    const listedAt = new RegExp(timeHeader);
    const time = rows.find(r => visible(r.cells[0]) && visible(r.cells[1]) &&
      listedAt.test(r.cells[0].innerText.replace(/[\s：:()（）\/]/g,"")))?.cells[1];
    const states = new RegExp(statusKey);
    const status = rows.find(r => visible(r.cells[0]) && visible(r.cells[1]) &&
      states.test(r.cells[0].innerText.replace(/[\s：:()（）\/]/g,"")))?.cells[1].innerText.trim();
    return {urls:[...area.querySelectorAll("img")].map(i=>i.src),listedAt:time?.innerText.trim().slice(0,48) || "",
      ...(status && new RegExp(statusValue).test(status) ? {status} : {})};
  }
  const delay = () => new Promise(done=>setTimeout(done,200));
  for (let i=0; i<35; i++) {
    const number = document.querySelector(".goods-desc em")?.innerText.match(/商品编号\s*[:：]\s*(\d+)/)?.[1];
    const status = document.querySelector(".goods-status span")?.innerText.trim();
    if (!number || !status) { await delay(); continue; }
    if (number !== goods || status !== "已上架") return {error:"编号不符或商品未上架。"};
    const expand = document.querySelector(".van-text-ellipsis__action");
    if (expand?.innerText.trim() === "展开") expand.click();
    const tab = [...document.querySelectorAll('[role="tab"]')].find(t=>t.innerText.trim()==="游戏截图");
    if (!tab) { await delay(); continue; }
    if (tab.getAttribute("aria-selected") !== "true") tab.click();
    await delay();
    const urls = [...document.querySelectorAll('[role="tabpanel"] img.large[alt="大图"]')]
      .filter(img=>img.getClientRects().length).map(img=>img.src);
    if (urls.length) return {urls,title:document.querySelector(".van-text-ellipsis")?.innerText.replace(/收起\s*$/,"")};
  }
  return {error:"未读到在售详情或游戏截图。"};
}

export async function detailFor(row) {
  if (row.warehouse && !row.detail) throw new Error("未识别到与商品编号一致的详情链接。");
  const url = row.detail || "https://yxjyzh.com/#/game/detail?goods_id="+row.goods+"&account_id=nnOv";
  const tab = await chrome.tabs.create({url:"about:blank",active:false});
  try {
    await chrome.tabs.update(tab.id,{url});
    const page = await waitForPage(tab.id,new URL(url).origin);
    if (row.warehouse && /^\/(?:u\/)?login\/?$/i.test(new URL(page.url).pathname)) throw new MerchantLoginError();
    if (page.url !== url) throw new Error("详情页已跳转，请核对登录和上架状态。");
    const [entry] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:readDetail,
      args:[{goods:row.goods,camp:row.camp,warehouse:row.warehouse,detail:row.detail},listedAtHeader,statusHeader.source,shortStatus.source]});
    const data = entry?.result;
    if (data?.loginRequired) throw new MerchantLoginError();
    if (!data?.urls?.length) throw new Error(data?.error || "未找到游戏截图。");
    const title = row.title || data.title;
    if (!title) throw new Error("商品描述为空，请核对。");
    return {facts:[row.game,title].filter(Boolean).join(" "),urls:[...new Set(data.urls)],listedAt:data.listedAt || "",
      ...(data.status ? {status:data.status} : {})};
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(()=>null);
    if (current && !current.active && (current.url === url || current.url === "about:blank"))
      await chrome.tabs.remove(tab.id).catch(()=>{});
  }
}

export async function fetchPhoto(src) {
  const url = new URL(src);
  if (!["https://file.kejinlianmeng.com","https://file.hswlkj.com"].includes(url.origin) ||
      url.protocol !== "https:" || url.username || url.password) throw new Error("图片来源未批准。");
  const response = await fetch(url,{credentials:"omit",redirect:"error",signal:AbortSignal.timeout(15000)});
  const max = 5*1024*1024;
  if (!response.ok || Number(response.headers.get("content-length"))>max) throw new Error("图片不可用或超过 5 MB。");
  const blob = await response.blob();
  if (blob.size > max || !["image/png","image/jpeg"].includes(blob.type)) throw new Error("请检查图片格式或大小。");
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width*bitmap.height > 32000000) throw new Error("图片分辨率过高。");
    if (!isGameScreen(bitmap)) return null;
  } finally {
    bitmap.close();
  }
  return new Promise((resolve,reject)=>{
    const reader = new FileReader();
    reader.onload = ()=>resolve(reader.result);
    reader.onerror = ()=>reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
