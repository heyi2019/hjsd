import { mountWorkspace, showTab } from "./erpWorkspace.js";
import { defaults, limits } from "./publishLimits.js";
import { jobLabel } from "./queue.js";
import { collectionSettingsRequest } from "./erpCollectionSettings.js";
// 公开资源只提供入口，校验当前宿主后再挂载扩展自己的界面与逻辑。
async function connect() {
  const token = location.hash.slice(1);
  if (window === top || parent !== top || location.search || !token ||
      !["http://127.0.0.1:5188", "http://localhost:5188"].includes(location.ancestorOrigins[0])) return false;
  const tab = await chrome.tabs.getCurrent();
  const check = type => chrome.tabs.sendMessage(tab.id, { type, token }, { frameId: 0 });
  if (!await check("weibo:check")) return false;
  const response = await fetch(chrome.runtime.getURL("panel.html"));
  if (!response.ok) return false;
  const template = new DOMParser().parseFromString(await response.text(), "text/html");
  mountWorkspace(template);
  const { connectSharedProducts } = await import("./panel.js");
  window.addEventListener("message", event => {
    if (event.source !== parent || event.origin !== location.ancestorOrigins[0]) return;
    const msg = event.data;
    if (msg?.token === token && msg.type === "yyx:weibo:section" &&
        ["capture","products","queue","records","settings"].includes(msg.section)) {
      document.getElementById("tabs").hidden = true;
      showTab(msg.section,false);
      return;
    }
    if (msg?.token === token && msg.type === "yyx:weibo:activity" && event.ports.length === 1) {
      const port = event.ports[0];
      const run = async () => {
        if (msg.section === "settings") {
          if (msg.action === "save") {
            limits(msg.interval,msg.daily);
            await navigator.locks.request("weibo-queue",{ifAvailable:true},async lock=>{
              if (!lock || (await chrome.storage.session.get("weiboSchedule")).weiboSchedule)
                throw new Error("有任务正在执行或已预约，请稍后调整发布频率。");
              await chrome.storage.local.set({interval:msg.interval,daily:msg.daily});
            });
          }
          return chrome.storage.local.get(defaults);
        }
        if (!["queue","records"].includes(msg.section) || msg.action !== "read") throw new Error("无效页签");
        const {jobs=[]} = await chrome.storage.local.get("jobs");
        return {rows:jobs.filter(job=>(job.status==="sent") === (msg.section==="records")).map(job=>({
          id:job.id,code:job.code,price:job.price,count:job.count,status:jobLabel(job)
        }))};
      };
      run().then(result=>port.postMessage({result}),error=>port.postMessage({error:error.message})).finally(()=>port.close());
      return;
    }
    if (event.data?.type === "yyx:weibo:collection-settings" && event.data.token === token && event.ports.length === 1) {
      const port = event.ports[0];
      collectionSettingsRequest(event.data).then(result => port.postMessage({result}),
        error => port.postMessage({error:error.message})).finally(() => port.close());
      return;
    }
    if (event.data?.type === "yyx:weibo:products" && event.data.token === token && event.ports.length === 1) {
      connectSharedProducts(event.ports[0]);
      return;
    }
    if (event.data?.type !== "yyx:theme") return;
    const mode = event.data.mode;
    if (mode === "light" || mode === "dark") document.documentElement.style.colorScheme = mode;
  });
  return await check("weibo:ready");
}

if (!await connect().catch(() => false)) {
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  error.textContent = "请从宜游轩 ERP 本机工作台重新打开微博铺货。";
  document.body.replaceChildren(error);
}
