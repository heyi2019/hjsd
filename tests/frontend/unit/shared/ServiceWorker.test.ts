import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";

it("安装包下载绕过离线缓存，普通静态资源仍使用缓存", () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const source = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");
  const self = { location: { origin: "https://erp.example.com" }, addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; } };
  const caches = { match: () => Promise.resolve(undefined), open: () => Promise.resolve({ put: () => Promise.resolve() }) };
  runInNewContext(source, { self, caches, URL, fetch: () => Promise.resolve({ status: 200, type: "basic", headers: new Headers({ "content-type": "text/javascript" }), clone: () => ({}) }) });
  const download = vi.fn();
  handlers.fetch({ waitUntil: vi.fn(), request: { method: "GET", url: "https://erp.example.com/downloads/assistant.zip", mode: "cors" }, respondWith: download });
  expect(download).not.toHaveBeenCalled();
  const staticAsset = vi.fn();
  handlers.fetch({ waitUntil: vi.fn(), request: { method: "GET", url: "https://erp.example.com/assets/app.js", mode: "cors" }, respondWith: staticAsset });
  expect(staticAsset).toHaveBeenCalledOnce();
});

it("带哈希的图片和字体命中缓存不再请求，接口绕过缓存", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = { location: { origin: "https://erp.example.com" }, addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn; } };
  const fetch = vi.fn();
  const store = { match: vi.fn() };
  runInNewContext(readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8"), {
    self, caches: { open: async () => store }, URL, fetch, Response,
  });
  for (const [ext, type] of [["webp", "image/webp"], ["woff2", "font/woff2"]]) {
    const hit = new Response("cached", { headers: { "content-type": type } });
    store.match.mockResolvedValueOnce(hit);
    const request = { method: "GET", url: self.location.origin + "/assets/item-Abc12345." + ext };
    expect(await new Promise(resolve => handlers.fetch({ request, respondWith: resolve, waitUntil: vi.fn() }))).toBe(hit);
  }
  const respondWith = vi.fn();
  handlers.fetch({ request: { method: "GET", url: self.location.origin + "/api/orders" }, respondWith });
  expect(respondWith).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("首页带查询参数时可回退缓存，冷启动断连只重试一次", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = { location: { origin: "https://erp.example.com" }, addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; } };
  const shell = new Response("shell", { headers: { "content-type": "text/html" } });
  const online = new Response("online", { headers: { "content-type": "text/html" } });
  const match = vi.fn().mockResolvedValueOnce(shell);
  const caches = { open: async () => ({ match }) };
  const fetch = vi.fn().mockResolvedValueOnce({ status: 503 }).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(online);
  runInNewContext(readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8"), {
    self, caches, URL, fetch, Response, setTimeout: (callback: () => void) => callback(),
  });
  const navigate = () => new Promise((resolve) => handlers.fetch({
    request: { method: "GET", url: "https://erp.example.com/?v=2", mode: "navigate" },
    respondWith: resolve, waitUntil: vi.fn(),
  }));
  expect(await navigate()).toBe(shell);
  expect(match).toHaveBeenCalledWith("/");
  expect(await navigate()).toBe(online);
  expect(fetch).toHaveBeenCalledTimes(3);
  fetch.mockRejectedValue(new Error("offline"));
  const offline = await navigate() as Response;
  expect(offline.status).toBe(503);
  expect(await offline.text()).toContain("/boot-recovery.js");
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("登录预生成样式仅在无令牌或存储不可用时请求", () => {
  const source = readFileSync(resolve(process.cwd(), "public/boot-recovery.js"), "utf8");
  const run = (getItem: (key: string) => string | null) => {
    const page = new DOMParser().parseFromString(
      '<link id="login-styles" rel="stylesheet" data-src="/assets/login.css">', "text/html",
    );
    runInNewContext(source, { window: new EventTarget(), document: page, localStorage: { getItem } });
    return page.getElementById("login-styles")?.getAttribute("href");
  };
  expect(run(key => key === "hj.access-token" ? "present" : null)).toBeNull();
  expect(run(() => null)).toBe("/assets/login.css");
  expect(run(() => { throw new Error("storage disabled"); })).toBe("/assets/login.css");
});

it("资金总览只在有令牌且非省流慢网时预取静态模块", () => {
  const source = readFileSync(resolve(process.cwd(), "public/boot-recovery.js"), "utf8");
  function preload(hash: string, token: string | null, effectiveType = "4g", saveData = false, desktop = false) {
    const page = new DOMParser().parseFromString(
      '<link id="login-styles" rel="stylesheet" data-src="/assets/login.css">', "text/html",
    );
    const script = page.createElement("script");
    const append = vi.spyOn(page.head, "append");
    script.dataset.funds = "/assets/shell.js /assets/funds.js";
    for (const key of ["customers", "workbench", "ledger", "inventory"]) {
      script.dataset[key] = `/assets/${key}.js`;
    }
    script.dataset.workbenchExtra = "/assets/period.js";
    script.dataset.workbench += " /assets/workbench.css";
    Object.defineProperty(page, "currentScript", { value: script });
    runInNewContext(source, {
      window: Object.assign(new EventTarget(), { matchMedia: () => ({ matches: desktop }) }), document: page, localStorage: { getItem: () => token },
      location: { hash }, navigator: { connection: { effectiveType, saveData } },
    });
    const style = page.querySelector<HTMLLinkElement>('link[href="/assets/workbench.css"]');
    if (token && ["", "#/", "#/workbench"].includes(hash) && !saveData && ["4g", "3g"].includes(effectiveType)) {
      expect(append).toHaveBeenCalledTimes(1);
      expect(style?.rel).toBe("preload");
      expect(style?.as).toBe("style");
      expect(style?.crossOrigin).toBe("");
    } else expect(style).toBeNull();
    return Array.from(page.querySelectorAll('link[rel="modulepreload"]'), link => link.getAttribute("href"));
  }
  expect(preload("#/workbench", "present", "4g", false, true)).toEqual(["/assets/workbench.js", "/assets/period.js"]);
  expect(preload("#/workbench", "present", "3g", false, true)).toEqual(["/assets/workbench.js"]);
  expect(preload("#/workbench", "present", "4g", true, true)).toEqual([]);
  expect(preload("#/funds", "present")).toEqual(["/assets/shell.js", "/assets/funds.js"]);
  expect(preload("#/funds", null)).toEqual([]);
  expect(preload("#/funds", "present", "4g", true)).toEqual([]);
  expect(preload("#/funds", "present", "2g")).toEqual([]);
  expect(preload("#/funds?tab=deposits", "present")).toEqual([]);
  for (const path of ["customers", "business/ledger", "business/inventory"]) {
    expect(preload("#/" + path, "present")).toEqual([`/assets/${path.split("/").pop()}.js`]);
    expect(preload("#/" + path, null)).toEqual([]);
  }
  for (const root of ["", "#/", "#/workbench"]) {
    expect(preload(root, "present")).toEqual(["/assets/workbench.js", "/assets/period.js"]);
    expect(preload(root, "present", "3g")).toEqual(["/assets/workbench.js"]);
    expect(preload(root, null)).toEqual([]);
    expect(preload(root, "present", "2g")).toEqual([]);
    expect(preload(root, "present", "4g", true)).toEqual([]);
  }
  expect(preload("#/settings", "present")).toEqual([]);
});

it("未接管的页面在入口脚本恢复后才自动重载", async () => {
  const html = readFileSync(resolve(process.cwd(), "index.html"), "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");
  expect(page.querySelector("#root > form[method=get] button[type=submit]")?.textContent).toBe("重新加载");
  const script = page.createElement("script");
  script.type = "module";
  script.src = "https://erp.example.com/assets/index.js";
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response(null, { headers: { "content-type": "text/javascript" } }));
  const reload = vi.fn();
  const events = new EventTarget();
  vi.useFakeTimers();
  try {
    runInNewContext(readFileSync(resolve(process.cwd(), "public/boot-recovery.js"), "utf8"), {
      window: events, document: page, location: { reload, href: "https://erp.example.com/" },
      navigator: { onLine: true }, sessionStorage: { getItem: () => null, setItem: vi.fn() }, HTMLScriptElement,
      fetch, AbortController, setTimeout, clearTimeout, HTMLLinkElement, URL,
    });
    const error = new Event("error");
    Object.defineProperty(error, "target", { value: script });
    events.dispatchEvent(error);
    expect(page.querySelector("#boot-fallback")).toBeNull();
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetch).toHaveBeenCalledWith(script.src, expect.anything());
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("同源构建样式断网后在原节点重试一次，第二次失败交回页面处理", () => {
  const page = document.implementation.createHTMLDocument();
  const events = new EventTarget();
  const link = page.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://erp.example.com/assets/page.css";
  page.head.append(link);
  const setAttribute = vi.spyOn(link, "setAttribute");
  runInNewContext(readFileSync(resolve(process.cwd(), "public/boot-recovery.js"), "utf8"), {
    window: events, document: page, location: new URL("https://erp.example.com/"),
    navigator: { onLine: false }, HTMLLinkElement, HTMLScriptElement, URL, Event, setTimeout, clearTimeout,
  });
  const failed = vi.fn();
  events.addEventListener("error", failed);
  function fail() {
    const error = new Event("error");
    Object.defineProperty(error, "target", { value: link });
    events.dispatchEvent(error);
  }
  fail();
  expect(failed).not.toHaveBeenCalled();
  events.dispatchEvent(new Event("online"));
  expect(setAttribute).toHaveBeenCalledWith("href", "https://erp.example.com/assets/page.css");
  fail();
  expect(failed).toHaveBeenCalledOnce();
  expect(setAttribute).toHaveBeenCalledOnce();
});

it("入口依赖连续失败后冷却到期自动重试，持续失败最多自动刷新两次", async () => {
  vi.useFakeTimers();
  try {
    let stored: string | null = null;
    const sessionStorage = { getItem: () => stored, setItem: (_: string, value: string) => { stored = value; } };
    const reload = vi.fn();
    const fetch = vi.fn(async () => new Response(null, { headers: { "content-type": "text/javascript" } }));
    const boot = () => {
      const page = document.implementation.createHTMLDocument();
      page.body.innerHTML = '<div id="root"></div>';
      const script = page.createElement("script");
      script.type = "module";
      script.src = "https://erp.example.com/assets/main.js";
      const events = new EventTarget();
      runInNewContext(readFileSync(resolve(process.cwd(), "public/boot-recovery.js"), "utf8"), {
        window: events, document: page, location: { reload, href: "https://erp.example.com/" },
        navigator: { onLine: true }, sessionStorage, HTMLScriptElement, HTMLLinkElement,
        fetch, AbortController, Date, setTimeout, clearTimeout, URL,
      });
      const event = new Event("error");
      Object.defineProperty(event, "target", { value: script });
      events.dispatchEvent(event);
      return events;
    };
    boot();
    await vi.advanceTimersByTimeAsync(1500);
    expect(reload).toHaveBeenCalledOnce();
    const second = boot();
    await vi.advanceTimersByTimeAsync(2000);
    second.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(57999);
    expect(reload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(2);
    boot();
    await vi.advanceTimersByTimeAsync(180000);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("脚本请求不复用误缓存的 HTML，重试成功后缓存有效脚本", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const self = { location: { origin: "https://erp.example.com" }, addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; } };
  const wrong = new Response("<html>", { headers: { "Content-Type": "text/html" } });
  const valid = new Response("export default 1", { headers: { "Content-Type": "text/javascript" } });
  Object.defineProperty(valid, "type", { value: "basic" });
  const store = { match: async () => wrong, put: vi.fn() };
  const fetch = vi.fn().mockResolvedValueOnce(wrong).mockResolvedValueOnce(valid);
  runInNewContext(readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8"), {
    self, caches: { open: async () => store }, URL, fetch, Response, setTimeout: (callback: () => void) => callback(),
  });
  const jobs: Promise<unknown>[] = [];
  const request = { method: "GET", url: "https://erp.example.com/assets/app.js", mode: "cors" };
  const response = await new Promise((resolve) => handlers.fetch({
    request, respondWith: resolve, waitUntil: (job: Promise<unknown>) => jobs.push(job),
  }));
  await Promise.all(jobs);
  expect(response).toBe(valid);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(store.put).toHaveBeenCalledOnce();
  expect(await store.put.mock.calls[0][1].text()).toBe("export default 1");
});
