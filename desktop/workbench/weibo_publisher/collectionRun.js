import { claimCollection, finishCollection } from "./collectionSchedule.js";
import { collectProducts } from "./merchantCollection.js";

// 截图识别需要文档和画布。独立后台标签不加载发布面板，也不读取发布目标。
let stopped = false;
const notice = message => { document.getElementById("notice").textContent = message; };
async function run() {
  const token = location.hash.slice(1);
  history.replaceState(null,"","collectionRun.html");
  const plan = await claimCollection(token);
  if (!plan) return;
  chrome.storage.onChanged.addListener(changes => {
    if (changes.collectionPlan && changes.collectionPlan.newValue?.id!==plan.id) stopped = true;
  });
  try {
    const result = await navigator.locks.request("weibo-queue",{ifAvailable:true},async lock=>{
      if (!lock) return "另一个任务正在运行，跳过本次采集。";
      if ((await chrome.storage.session.get("weiboSchedule")).weiboSchedule) return "已有微博发布预约，跳过本次采集。";
      if ((await chrome.storage.local.get("collectionPlan")).collectionPlan?.id!==plan.id || stopped) return "采集计划已变更。";
      return collectProducts({pages:plan.pages,filters:plan.filters,fresh:true,stopped:()=>stopped,notice});
    });
    await finishCollection(plan,result);
  } catch (error) {
    await finishCollection(plan,"采集失败，"+error.message);
  }
}

run().finally(()=>window.close());
