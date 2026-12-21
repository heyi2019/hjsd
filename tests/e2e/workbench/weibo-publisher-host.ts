import { chromium, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { denyProxy } from "./weibo-offline";

export const localPanel = "http://127.0.0.1:5197/panel.html";

// 仅替代宿主的标签、内存存储和定时器。面板、队列、编辑器与回执判断均来自生产模块。
export async function publisherHost(folder: string) {
  const proxy = await denyProxy();
  const engine = await chromium.launch({ channel: "chromium", args: [
    "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1",
    "--proxy-server=http://127.0.0.1:" + proxy.port,
  ] });
  const context = await engine.newContext({ serviceWorkers: "block", acceptDownloads: true });
  const tabs = new Map<number, Page>();
  const alarms = new Map<string, ReturnType<typeof setTimeout>>();
  const storage = { local: new Map<string, unknown>(), session: new Map<string, unknown>() };
  let sequence = 0;
  const register = (page: Page) => {
    for (const [id, existing] of tabs) if (page === existing) return id;
    const id = ++sequence;
    tabs.set(id, page);
    page.once("close", () => tabs.delete(id));
    return id;
  };
  context.on("page", register);
  await context.route(localPanel.replace("panel.html","**"), route => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (!/^(?:chrome\/)?[\w-]+\.(?:html|js|css)$/.test(file)) return route.abort();
    if (file === "panel.html") {
      const body = readFileSync(path.join(folder,file),"utf8").replace('<script type="module" src="panel.js">',
        '<script src="host-shim.js"></script><script type="module" src="panel.js">');
      return route.fulfill({contentType:"text/html",body});
    }
    return route.fulfill({path:path.join(folder,file)});
  });
  await context.exposeBinding("__host",async ({page,frame},method:string,args:any) => {
    if (frame.url().split("?")[0] !== localPanel) throw new Error("非本机面板");
    if (method.startsWith("storage.")) {
      const area = storage[args.area as keyof typeof storage];
      if (method==="storage.get") {
        const keys = args.keys;
        if (keys == null) return Object.fromEntries(area);
        const fields = typeof keys==="string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return Object.fromEntries(fields.map((k:string)=>[k,area.has(k) ? area.get(k) : typeof keys === "object" ? keys[k] : undefined]));
      }
      const changes:Record<string,unknown> = {};
      const keys = args.items ? Object.keys(args.items) : args.keys == null ? [...area.keys()] : [args.keys].flat();
      for (const key of keys) {
        changes[key] = {oldValue:area.get(key), newValue:args.items?.[key]};
        if (args.items) area.set(key,args.items[key]);
        else area.delete(key);
      }
      await Promise.all(context.pages().flatMap(p=>p.frames()).filter(f=>f.url().startsWith(localPanel))
        .map(f=>f.evaluate(detail=>window.dispatchEvent(new CustomEvent("yyx:storage-changed",{detail})),
          {area:args.area,changes}).catch(()=>{})));
      return;
    }
    if (method==="alarms.getAll") return [...alarms.keys()].map(name=>({name}));
    if (method==="alarms.create" || method==="alarms.clear") {
      clearTimeout(alarms.get(args.name));
      alarms.delete(args.name);
      if (method==="alarms.create") alarms.set(args.name,setTimeout(async()=>{
        alarms.delete(args.name);
        const plan = storage.session.get("weiboSchedule") as {id:string} | undefined;
        if (plan && args.name==="weibo-publish:"+plan.id)
          await context.newPage().then(p=>p.goto(localPanel+"?scheduled="+plan.id)).catch(()=>{});
      },Math.max(0,args.info.when-Date.now())));
      return true;
    }
    if (method==="downloads.download") return frame.evaluate(({url,filename})=>{
      const a = document.createElement("a");
      a.href=url; a.download=filename.split("/").pop(); a.click();
    },args);
    const describe = (p:Page) => ({id:register(p),url:p.url(),status:"complete",active:false});
    if (method==="tabs.create") return describe(await context.newPage());
    if (method==="tabs.getCurrent") return describe(page);
    if (method==="tabs.query") return [...tabs.values()].filter(p=>[args.info.url].flat()
      .some((prefix:string)=>p.url().startsWith(prefix.replace(/\*$/,"")))).map(describe);
    const target = tabs.get(args.id ?? args.tabId);
    if (!target) throw new Error("标签已关闭");
    if (method==="tabs.update" && args.props.url) {
      if (new URL(args.props.url).origin!=="https://weibo.com") throw new Error("不支持的模拟页面");
      await target.goto(args.props.url);
    }
    if (method==="tabs.get" || method==="tabs.update") return describe(target);
    if (method==="tabs.remove") return target.close();
    if (method==="scripting.executeScript") {
      if (!/^https:\/\/(weibo|yxjyzh)\.com\//.test(target.url())) throw new Error("无效模拟标签");
      const result = await target.evaluate(({fnSource,args})=>(0,eval)("("+fnSource+")")(...args),args);
      return [{result,documentId:String(args.tabId)}];
    }
    throw new Error("未知宿主调用 "+method);
  });
  return {context,register,async close(){
    for (const timer of alarms.values()) clearTimeout(timer);
    await engine.close();
    proxy.server.close();
  }};
}
