export const defaults = {interval:"60",daily:"10"};

export function limits(interval,daily) {
  if (!/^[1-9]\d{0,4}$/.test(interval) || Number(interval)>86400)
    throw new Error("发布间隔请填 1 至 86400 秒的整数。");
  if (!/^[1-9]\d{0,3}$/.test(daily)) throw new Error("每日上限请填 1 至 9999 的整数。");
  return {interval:Number(interval),daily:Number(daily)};
}

export function timestamp(job) {
  return job.sentAt || job.attemptAt || Date.parse(job.updated);
}

export function usage(jobs, date = new Date()) {
  const day = date.toDateString();
  let used = 0, last = 0;
  for (const job of jobs) {
    if (!["sent","unknown"].includes(job.status)) continue;
    const at = timestamp(job);
    if (!at || new Date(at).toDateString()===day) used++;
    if (at) last = Math.max(last,at);
  }
  return {day,used,last};
}

export async function waitForSlot(jobs,policy,day,stopped,notice) {
  const {used,last} = usage(jobs);
  if (used>=policy.daily) return "今日已达发布上限。";
  const until = last + policy.interval*1000;
  while (!stopped() && day===new Date().toDateString()) {
    const remaining = until-Date.now();
    if (remaining<=0) return "";
    notice("等待 "+Math.ceil(remaining/1000)+" 秒后处理下一条，可随时暂停。");
    await new Promise(done=>setTimeout(done,Math.min(remaining,300)));
  }
  return stopped() ? "已暂停。" : "日期已变化，请重新确认发布。";
}
