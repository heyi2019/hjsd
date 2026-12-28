import { unavailable } from "./merchantSnapshot.js";
import { availableCode, checkInternalText, incrementCode, productPatch } from "./productCatalog.js";
import { timestamp, usage, waitForSlot } from "./publishLimits.js";
import { confirmAction } from "./confirmation.js";
import { prepare } from "./weibo.js";
import { matchesListing } from "./listingIdentity.js";
import { readTopic, waitForTopic, verifyPublication, findPost } from "./postLookup.js";

const statusText = { ready: "待发布", paused: "已暂停", unknown: "待核对", sent: "微博提示发送成功", preview: "已预填", duplicate:"疑似重复 · 未发送" };
export const needsReview = job => ["unknown","preview","duplicate"].includes(job.status);
// 旧版人工确认只留下 message。读取时兼容，不迁移或改写其他任务。
export const manuallyMarked = job => job.status === "sent" &&
  (job.confirmation === "manual" || (!job.confirmation && job.message === "人工核对"));
export const jobLabel = job => manuallyMarked(job) ? "人工标记已发" : statusText[job.status];
export const pending = job => ["ready", "paused"].includes(job.status);
const db = chrome.storage.local;
const store = async jobs => db.set({ jobs });

export async function load() {
  const { jobs = [], next = "YYW001", topics = "", products = [] } = await db.get(["jobs", "next", "topics", "products"]);
  // 只在读取可执行任务时去掉旧模板尾注。已经发送或可能已发的正文保留原样。
  for (const job of jobs) {
    if (!pending(job)) continue;
    const footer = "\n商品编号 " + job.goods + " · 详情请私信";
    if (job.copy.endsWith(footer)) job.copy = job.copy.slice(0, -footer.length) + "\n详情请私信";
  }
  return { jobs, next: availableCode(next, jobs, products), topics, products };
}

function checkPublicCopy({copy, goods, code, price}) {
  const body = copy.replace(code, "").replace(/[¥￥]\s*(\d+(?:\.\d+)?)/, (match, value) => value === price ? "" : match);
  if (/(?:商户|商家|商品|货源)\s*编号|货号/.test(copy) || body.split(/\D+/).includes(goods))
    throw new Error("请从公开文案移除商户编号，保留我方编号。");
  if (!matchesListing(copy, {code, price, goods}))
    throw new Error("请核对文案，需包含完整我方编号及唯一的 ¥ 售价。");
}

// 独立面板只询问货源状态。ERP 页面不接收任务、图文、微博账号或任何发布授权。
let sharedCapture;
const stockQuery = "weibo:check-availability";
const stockResult = row => ({known:!!row,available:row?.shelfStatus==="在售" && !row.syncIssue});
const connectionError = () => new Error("无法核实共享货源，请保持 ERP 微博铺货页已连接，核实后重试。");

export function setSharedCapture(get) {
  sharedCapture = get;
  chrome.runtime.onMessage.addListener((message,sender,respond) => {
    if (message?.type!==stockQuery || sender.id!==chrome.runtime.id ||
        sender.url?.split("?")[0]!==chrome.runtime.getURL("panel.html") ||
        typeof message.goods!=="string" || !/^[0-9]{1,18}$/.test(message.goods)) return;
    get(message.goods).then(stockResult).then(respond,()=>respond({known:false,available:false}));
    return true;
  });
}

async function checkConnectedStock(goods) {
  let timer;
  try {
    const timeout = new Promise(resolve=>{ timer=setTimeout(resolve,15000); });
    const result = await Promise.race([chrome.runtime.sendMessage({type:stockQuery,goods}),timeout]);
    if (result?.known!==true || typeof result.available!=="boolean") throw connectionError();
    return result;
  } catch {
    throw connectionError();
  } finally {
    clearTimeout(timer);
  }
}

// 整批检查、每件上传前及点击前共用已关联编号。关联一旦确认，本批内不能因断连而退回本机。
export async function checkAvailability(items, sharedGoods = new Set()) {
  const {collected=[]} = await db.get("collected");
  const blocked = new Map();
  for (const row of collected) {
    // 核对异常可能没有新的核价时间，不能仅凭 ERP 上一次的在售状态放行。
    const reason = unavailable(row) ? row.shelfStatus : row.syncIssue || (row.restricted && "货源受限");
    if (reason) blocked.set(row.goods,reason);
  }
  const checked = new Set();
  for (const item of items) {
    const status = blocked.get(item.goods);
    if (status) throw new Error((item.code || item.goods)+" 的货源状态为「"+status+"」，请先在商品管理重新核实。");
    if (item.requiresSharedCheck) sharedGoods.add(item.goods);
    if (checked.has(item.goods) || (!sharedCapture && !sharedGoods.has(item.goods))) continue;
    const result = sharedCapture ? stockResult(await sharedCapture(item.goods)) : await checkConnectedStock(item.goods);
    if (!result.known) {
      if (sharedGoods.has(item.goods)) throw connectionError();
      continue;
    }
    if (!result.available) throw new Error((item.code || item.goods)+" 的 ERP 共享货源不可售或未核实，请先核对商品状态。");
    sharedGoods.add(item.goods);
    checked.add(item.goods);
  }
  return sharedGoods;
}

export async function enqueue(draft, urls, images, archive) {
  const sharedGoods = await checkAvailability([draft]);
  checkPublicCopy(draft);
  const { jobs, products } = await load();
  const linked = jobs.filter(job => job.goods === draft.goods);
  const added = urls.filter(url => !linked.some(job => job.url === url));
  if (!added.length) throw new Error("该商品和超话已存在，请在发布队列核对。");
  const product = products.find(item => item.goods === draft.goods);
  const code = linked.at(-1)?.code || (!archive && product?.code);
  if (code && code !== draft.code) throw new Error("该商品请沿用我方编号 "+code+"，核对文案后再入队。");
  if ([...jobs,...products].some(item => item.code === draft.code && item.goods !== draft.goods))
    throw new Error("我方编号已用于其他商品，请修改。");
  const saved = archive ? productPatch({jobs, products}, archive) : {};
  checkInternalText(draft.facts+"\n"+draft.copy, archive?.record || product);
  const batch = crypto.randomUUID();
  const now = new Date().toLocaleString("zh-CN", {hour12:false});
  const rows = added.map(url => ({ ...draft, batch, id: crypto.randomUUID(), url, count: images.length,
    ...(sharedGoods.has(draft.goods) ? {requiresSharedCheck:true} : {}),
    status: "ready", created: now, updated: now }));
  const next = incrementCode(draft.code);
  // 图片按批保存，多超话共享一份本机存档。
  await db.set({ ...saved, jobs: [...jobs, ...rows], [batch]: images, next, topics: urls.join("\n") });
  return added.length;
}

export async function pictures(job) {
  const images = (await db.get(job.batch))[job.batch];
  if (!images?.length || images.length !== job.count) throw new Error("图片存档不完整，请检查本机存储。");
  return images;
}

async function update(jobs, job, status, message = "") {
  Object.assign(job, { status, message, updated: new Date().toLocaleString("zh-CN", {hour12:false}) });
  await store(jobs);
}

// 核对只更新独立证据，不能影响回执、发布时间或旧任务的额度。
async function saveCheck(jobs,job,result) {
  job.verification = {...result, checkedAt:Date.now()};
  await store(jobs);
}

export async function lookup(id) {
  const {jobs} = await load();
  const job = jobs.find(j=>j.id===id);
  if (!job || pending(job) || job.postUrl) throw new Error("任务已变化，请刷新后再核对。");
  const result = await findPost(job);
  if (job.status==="sent") await saveCheck(jobs,job,result);
  return {...result,status:job.status,updated:job.updated};
}

export async function resolve(id, choice, postUrl) {
  const { jobs } = await load();
  const job = jobs.find(j => j.id === id);
  if (!job) throw new Error("任务已更新，请刷新。");
  if (postUrl && !/^https:\/\/weibo\.com\/\d+\/[a-zA-Z0-9]+$/.test(postUrl)) throw new Error("原帖链接无效。");
  if (job.status==="sent" && (choice==="attach" || choice==="detach")) {
    if (choice==="attach" && !job.postUrl && postUrl) job.postUrl = postUrl;
    else if (choice==="detach" && job.postUrl===postUrl && postUrl) {
      delete job.postUrl;
      delete job.verification;
    }
    else throw new Error("原帖链接已变化，请重新核对。");
    // 补录链接不改变回执来源、发送时间或旧任务用于计算额度的 updated。
    await store(jobs);
    return job.code+(job.postUrl ? " · 已保存人工核实的原帖链接。" : " · 已移除链接，发送状态不变。");
  }
  if (choice==="review" && manuallyMarked(job)) {
    // 仍占用原日期的额度，只有核实未发后才允许恢复到可执行队列。
    job.attemptAt = timestamp(job) || Date.now();
    delete job.sentAt;
    delete job.confirmation;
    delete job.postUrl;
    delete job.verification;
    const message = "已撤回人工标记，未取得微博成功回执。请核对超话发帖记录，ERP 不会自动重发。";
    await update(jobs,job,"unknown",message);
    return job.code+" · "+message;
  }
  if (choice === "remove" && pending(job)) {
    const rest = jobs.filter(j => j !== job);
    await store(rest);
    if (!rest.some(j => j.batch === job.batch)) await db.remove(job.batch);
  } else if (needsReview(job) && ["sent", "ready"].includes(choice)) {
    if (choice==="sent") {
      job.sentAt = job.status==="unknown" ? timestamp(job) || Date.now() : Date.now();
      job.confirmation = "manual";
      if (postUrl) job.postUrl = postUrl;
    } else {
      delete job.attemptAt;
      delete job.sentAt;
      delete job.confirmation;
      delete job.publisher;
      delete job.previousLinks;
    }
    await update(jobs, job, choice, "人工核对");
    return job.code+(choice==="sent" ? " · 已人工标记，未执行发送。" : " · 已恢复为待发布，未执行发送。");
  } else {
    throw new Error("任务状态已变化，请重新核对。");
  }
}

export function batchSummary(list) {
  for (const job of list) checkPublicCopy(job);
  return list.map(j => j.code + " · ¥" + j.price + " · " + j.count + " 张" +
    (j.sync ? " · 同步到个人微博 · " : " · 仅超话 · ") + j.url).join("\n");
}

class ExistingPost extends Error {}

// 第一次在传图前检查，第二次在点击前检查异步加载的帖子和账号。遇到旧帖须人工核实。
function checkTopic(job,current,previousUid) {
  if (previousUid && current?.uid!==previousUid) throw new Error("微博账号已变化或无法识别，已暂停。");
  if (current?.links.length) {
    job.publisher = current.uid;
    throw new ExistingPost(job.code+" 发送前已有匹配原帖。请查找并核对原帖，关闭可能存在的草稿。");
  }
}

export async function execute(preview, stopped, refresh, policy, notice, scheduled, confirmed = false) {
  const { jobs } = await load();
  const todo = scheduled ? await scheduled.select(jobs) : jobs.filter(pending);
  if (!todo.length) throw new Error("没有待处理任务。");
  const {used,day} = usage(jobs);
  if (!preview && used>=policy.daily) return "今日已达发布上限。";
  const list = todo.slice(0,preview ? 1 : policy.daily-used);
  const sharedGoods = await checkAvailability(list,new Set(scheduled?.sharedGoods));
  const summary = batchSummary(list);
  if (!preview && !scheduled && !confirmed) {
    const question = "请确认已核对微博登录账号、全部图文和目标超话。将公开发布 " + list.length + " 条，间隔至少 " + policy.interval + " 秒，今日剩余 " + (policy.daily-used) + " 条。\n" + summary;
    if (!(await confirmAction(question,"确认发布"))) return "已取消，没有发布。";
  }
  let uid = scheduled?.uid;
  for (const job of list) {
    if (stopped()) return "已暂停。";
    if (!preview) {
      const reason = await waitForSlot(jobs,policy,day,stopped,notice);
      if (reason) return reason;
      notice("正在预填 "+job.code+"，请等待预填完成。");
    }
    let target;
    let attempted = false;
    try {
      const beforeFill = async scope => {
        if (sharedCapture || sharedGoods.has(job.goods)) await checkAvailability([job],sharedGoods);
        if (stopped()) throw new Error("已暂停，未点击发布。");
        if (preview) return;
        const current = scheduled ? await waitForTopic(job,scope,uid,stopped) : await readTopic(job,scope);
        if (stopped()) throw new Error("已暂停，未点击发布。");
        scheduled?.checkTime();
        checkTopic(job,current,uid);
        uid = current?.uid;
      };
      const prepared = await prepare(job.url, job.copy, await pictures(job), job.sync === true,
        {beforeFill,background:!!scheduled});
      if (preview) {
        await update(jobs, job, "preview", "只完成预填，ERP 未点击发送。确认未发并关闭草稿后再恢复任务。");
        return "已预填，未点击发布。请到微博页面核对。";
      }
      if (stopped() || day!==new Date().toDateString()) {
        await update(jobs, job, "paused", "已预填但未点击，请关闭草稿后继续。");
        return job.message;
      }
      target = prepared.target;
      const before = scheduled ? await waitForTopic(job,target,uid,stopped) : await readTopic(job,target);
      if (sharedCapture || sharedGoods.has(job.goods)) await checkAvailability([job],sharedGoods);
      scheduled?.checkTime();
      checkTopic(job,before,uid);
      uid = before?.uid;
      job.publisher = before?.uid;
      job.previousLinks = before?.links || [];
      // 先落盘；即使点击瞬间扩展被关闭，下次也不会重发。
      job.attemptAt = Date.now();
      await update(jobs, job, "unknown", "发布结果未确认，请先查看微博。");
      if (stopped() || day!==new Date().toDateString()) {
        delete job.attemptAt;
        await update(jobs,job,"paused","已暂停，未点击发布，请关闭草稿后继续。");
        return job.message;
      }
      scheduled?.checkTime();
      attempted = true;
      await prepared.send(scheduled?.deadline);
      job.sentAt = Date.now();
      scheduled?.advance(job.sentAt);
      job.confirmation = "weibo";
      await update(jobs, job, "sent");
    } catch (error) {
      if (!attempted) delete job.attemptAt;
      const status = attempted ? "unknown" : error instanceof ExistingPost ? "duplicate" : "paused";
      await update(jobs, job, status, error.message);
      return statusText[job.status] + " · " + job.message;
    }
    // 已持久化的发送回执独立于后续核对，查找失败不能让任务变成可重发。
    notice(job.code+" · 已收到微博回执，正在核对超话原帖。");
    const result = await verifyPublication(job,target,stopped);
    await saveCheck(jobs,job,result);
    await refresh();
  }
  return "本批已收到 " + list.length + " 条发布成功提示。" + (usage(jobs).used>=policy.daily ? "今日已达发布上限。" : "");
}
