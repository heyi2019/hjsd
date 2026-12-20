// 每日采集独立于微博预约。闹钟只唤醒一次，浏览器重启后从下一个时刻开始。
const db = chrome.storage.local;
const session = chrome.storage.session;
const locked = fn => navigator.locks.request("weibo-collection-plan",fn);
const name = plan => "weibo-collect:"+plan.id+":"+plan.next;
const current = async () => (await db.get("collectionPlan")).collectionPlan;
const late = when => Date.now()-when>120000;
const report = message => db.set({
  collectionReport:new Date().toLocaleString("zh-CN",{hour12:false})+" · "+message,
});

export function dailyTimes(text) {
  const times = [...new Set(text.trim().split(/[\s,，、;；]+/))].sort();
  if (times.some(time=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)))
    throw new Error("每日采集时间请按 09:00、15:00 的格式填写。");
  return times;
}

function nextTime(times) {
  const now = Date.now();
  for (let day=0; day<=2; day++) {
    for (const time of times) {
      const date = new Date(now);
      date.setDate(date.getDate()+day);
      const [h,m] = time.split(":").map(Number);
      date.setHours(h,m,0,0);
      if (date.getHours()===h && date.getMinutes()===m && date.getTime()>now) return date.getTime();
    }
  }
  throw new Error("未找到可用的采集时间。");
}

async function replacePlan(old,settings) {
  const plan = {...settings,next:settings.enabled ? nextTime(settings.times) : null};
  if (plan.enabled) await chrome.alarms.create(name(plan),{when:plan.next});
  try {
    if (plan.enabled) await session.set({collectionReady:true});
    await db.set({collectionPlan:plan});
  } catch (error) {
    if (plan.enabled) await chrome.alarms.clear(name(plan));
    throw error;
  }
  if (old?.enabled && name(old)!==name(plan)) await chrome.alarms.clear(name(old));
  return plan;
}

export function saveCollection(settings, expectedId) {
  return locked(async () => {
    const old = await current();
    if (old?.id!==expectedId) throw new Error("另一窗口已修改采集设置，请刷新后核对。");
    return replacePlan(old,{...settings,id:crypto.randomUUID()});
  });
}

export function disableCollection() {
  return locked(async () => {
    const old = await current();
    if (!old?.enabled) return old;
    return replacePlan(old,{...old,id:crypto.randomUUID(),enabled:false});
  });
}

export function restoreCollection() {
  return locked(async () => {
    const plan = await current();
    if (plan?.enabled) {
      await replacePlan(plan,plan);
      if (plan.next<=Date.now()) await report("浏览器已重启，错过的时刻不补采。");
    }
  }).catch(error=>report("恢复自动采集失败，"+error.message));
}

export function wakeCollection(alarm) {
  if (!alarm.name.startsWith("weibo-collect:")) return;
  return locked(async () => {
    const plan = await current();
    if (!plan?.enabled || alarm.name!==name(plan)) return;
    if (Date.now()<plan.next) return chrome.alarms.create(name(plan),{when:plan.next});
    // 在启动截图处理前推进下次时间，重复通知不能再次领取。
    const {collectionReady,weiboSchedule} = await session.get(["collectionReady","weiboSchedule"]);
    await replacePlan(plan,plan);
    if (!collectionReady) return report("浏览器已重启，错过的时刻不补采。");
    if (late(plan.next)) return report("已错过本次采集时间，不补采。");
    if (weiboSchedule) return report("已有微博发布预约，跳过本次采集。");
    const token = crypto.randomUUID();
    await session.set({collectionRun:{token,id:plan.id,when:plan.next}});
    try {
      await chrome.tabs.create({url:chrome.runtime.getURL("collectionRun.html#"+token),active:false});
    } catch (error) {
      await session.remove("collectionRun");
      throw error;
    }
  }).catch(error=>report("启动自动采集失败，"+error.message));
}

// 只有闹钟刚刚签发的一次性任务可以启动采集，刷新或恢复旧标签页不会再执行。
export function claimCollection(token) {
  return locked(async () => {
    const {collectionRun:run} = await session.get("collectionRun");
    if (!run || run.token!==token) return;
    await session.remove("collectionRun");
    const plan = await current();
    if (!plan?.enabled || plan.id!==run.id) return;
    if (late(run.when)) return report("已错过本次采集时间，不补采。");
    return plan;
  });
}

export function finishCollection(plan,message) {
  return locked(async () => {
    const latest = await current();
    if (latest?.id===plan.id && latest.next===plan.next) await report(message);
  });
}
