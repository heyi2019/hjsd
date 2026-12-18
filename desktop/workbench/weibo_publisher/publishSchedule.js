import { usage } from "./publishLimits.js";
import { confirmAction } from "./confirmation.js";
import { batchSummary, checkAvailability, execute, load, pictures } from "./queue.js";
import { waitForTopic } from "./postLookup.js";
import { openWeiboPage } from "./weibo.js";

// 预约授权只在当前浏览器会话有效。重启后即便闹钟仍在，也不能凭它发送。
const session = chrome.storage.session;
const alarmName = id => "weibo-publish:" + id;
const tolerance = 120000;
const localDate = ms => new Date(ms).toLocaleString("zh-CN",{hour12:false});
export const scheduleLabel = plan => localDate(plan.when) + " · " + plan.ids.length + " 条 · 微博 UID " + plan.uid +
  (plan.sharedGoods?.length ? " · 请保持 ERP 微博铺货页已连接，无法核实共享货源时停止" : "");
export const scheduleState = () => session.get(["weiboSchedule","scheduleReport"]);

function assertFuture(when) {
  if (!Number.isFinite(when) || when <= Date.now()) throw new Error("请选择未来的开始时间。");
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))).join(".");
}

// 会话里只保存摘要，避免复制长图。多超话共用同一份图片时只读一次。
async function fingerprint(list) {
  const batches = new Map();
  const data = [];
  for (const job of list) {
    const {id,batch,code,goods,price,url,copy,count,sync,status} = job;
    if (!batches.has(batch)) {
      const hashes = [];
      for (const src of await pictures(job)) hashes.push(await digest(src));
      batches.set(batch,hashes);
    }
    data.push([id,batch,code,goods,price,url,copy,count,sync,status,!!job.requiresSharedCheck,batches.get(batch)]);
  }
  return digest(JSON.stringify(data));
}

async function identify(job) {
  const tab = await openWeiboPage(job.url,false);
  try {
    const current = await waitForTopic(job,{tabId:tab.id});
    if (current.links.length) throw new Error(job.code+" 已有匹配原帖，请先核对。");
    return current.uid;
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(()=>null);
    if (current?.url===job.url && !current.active) await chrome.tabs.remove(tab.id).catch(()=>{});
  }
}

// 与立即发布、取消预约、到点领取共用面板的 weibo-queue 锁。等待期间不占锁。
export async function bookSchedule(time,policy,notice) {
  const when = new Date(time).getTime();
  assertFuture(when);
  if ((await scheduleState()).weiboSchedule) throw new Error("已有预约，请先取消。");
  const {jobs} = await load();
  const {used,last} = usage(jobs,new Date(when));
  if (used>=policy.daily) throw new Error("预约当天已达发布上限。");
  const earliest = Math.ceil((last+policy.interval*1000)/1000)*1000;
  if (when<earliest) throw new Error("按当前发布间隔，最早可从 "+localDate(earliest)+" 开始。");
  const list = jobs.filter(job=>job.status==="ready").slice(0,policy.daily-used);
  if (!list.length) throw new Error("请先加入待发布任务，暂停和待核对任务不会预约。");
  const sharedGoods = await checkAvailability(list);
  const summary = batchSummary(list);
  notice("正在核对微博登录账号和预约图文，不会上传或发送。");
  const uid = await identify(list[0]);
  const plan = {id:crypto.randomUUID(),when,uid,policy,ids:list.map(j=>j.id),hash:await fingerprint(list),
    sharedGoods:[...sharedGoods]};
  assertFuture(when);
  const question = "确认定时公开发布？\n"+scheduleLabel(plan)+"\n请核对账号和全部图文。间隔至少 "+policy.interval+
      " 秒，仅发送下列任务。\n"+summary;
  if (!(await confirmAction(question,"确认预约"))) return "已取消，没有预约。";
  assertFuture(when);
  await session.set({weiboSchedule:plan,scheduleReport:""});
  try {
    await chrome.alarms.create(alarmName(plan.id),{when});
  } catch (error) {
    await session.remove("weiboSchedule");
    throw error;
  }
  return sharedGoods.size ? "预约成功。请保持 ERP 微博铺货页已连接、浏览器运行和电脑唤醒。" :
    "预约成功。可关闭助手页，请保持浏览器运行和电脑唤醒。";
}

export async function cancelSchedule(id) {
  const {weiboSchedule:plan} = await scheduleState();
  if (!plan || plan.id!==id) throw new Error("预约状态已变化，请检查队列。");
  await session.set({weiboSchedule:null,scheduleReport:"预约已取消，队列保留。"});
  await chrome.alarms.clear(alarmName(id));
  return "已取消预约。";
}

export async function wakeSchedule(alarm) {
  const {weiboSchedule:plan} = await scheduleState();
  if (!plan || alarm.name!==alarmName(plan.id)) return;
  await chrome.tabs.create({url:chrome.runtime.getURL("panel.html?scheduled="+plan.id),active:true});
}

export async function runSchedule(id,stopped,refresh,notice) {
  const {weiboSchedule:plan} = await scheduleState();
  if (!plan || id!==plan.id || Date.now()<plan.when) return "预约已取消或尚未到时间，未执行。";
  // 在首次打开微博前消费一次性授权。刷新、再次唤醒或意外关闭均不会重放。
  await session.set({weiboSchedule:null,scheduleReport:"预约已启动，请在新打开的助手页查看进度或暂停。"});
  const day = new Date(plan.when).toDateString();
  const scheduled = {
    uid:plan.uid,
    sharedGoods:plan.sharedGoods,
    deadline:plan.when+tolerance,
    checkTime() {
      if (day!==new Date().toDateString() || Date.now()>this.deadline)
        throw new Error("已错过预约时间，请核对后重新预约，不会自动补发。");
    },
    advance(sentAt) {
      this.deadline = sentAt + plan.policy.interval*1000 + tolerance;
    },
    async select(jobs) {
      this.checkTime();
      const rows = new Map(jobs.map(j=>[j.id,j]));
      const list = plan.ids.map(key=>rows.get(key));
      if (list.some(j=>j?.status!=="ready") || await fingerprint(list)!==plan.hash)
        throw new Error("预约任务或配图已变化，整批未发送，请重新核对。");
      this.checkTime();
      return list;
    },
  };
  let message;
  try {
    message = await execute(false,stopped,refresh,plan.policy,notice,scheduled);
  } catch (error) {
    message = error.message;
  }
  await session.set({scheduleReport:"本次预约 · "+message});
  return message;
}
