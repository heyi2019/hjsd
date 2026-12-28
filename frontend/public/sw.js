/* 宜游轩 ERP Service Worker
 * 目标单一：弱网/断网时兜底静态资源与页面壳，让应用可打开、可复用已缓存界面。
 * 铁律：绝不缓存 /api/ 数据（数据实时性 + 登录态），API 一律 network-only 直放行。
 *
 * 缓存策略：
 *   - 导航请求（index.html 壳）  ：network-first，失败回退缓存壳。
 *   - 带哈希的构建资源优先读缓存，未带哈希的静态资源后台校验。
 *   - /api/ 与跨域请求            ：不拦截、不缓存。
 *
 * 更新机制：CACHE_VERSION 变化 → activate 时清除旧版本缓存（skipWaiting + claim 立即接管）。
 */
// 与仓库根 VERSION（主前端）对齐；发布新版本时同步 +1，使旧缓存随 activate 失效。
const CACHE_VERSION = "yiyouxuan-erp-v1.4.6";
const STATIC_CACHE = `${CACHE_VERSION}-static`;

const isApi = (url) => url.pathname.startsWith("/api/");
const isNavigation = (request) => request.mode === "navigate";

// 反向代理或登录跳转可能把 HTML 以 200 返回给脚本，不能让它污染后续启动。
function usable(response, path, shell) {
  if (!response || response.status !== 200 || response.redirected) return false;
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (shell) return type === "text/html";
  if (path.endsWith(".js")) return /^(application|text)\/(x-)?(java|ecma)script$/.test(type);
  if (path.endsWith(".css")) return type === "text/css";
  if (/\.(?:svg|png|webp|avif|jpe?g|gif)$/.test(path)) return type?.startsWith("image/");
  if (/\.woff2?$/.test(path)) return type?.startsWith("font/") || type === "application/octet-stream";
  return type !== "text/html";
}

// 首次访问通常早于服务接管，首页尚未缓存时也要能监听网络恢复。
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(STATIC_CACHE);
    const path = "/boot-recovery.js";
    const script = await fetch(new Request(path, { cache: "reload" }));
    if (!usable(script, path, false)) throw new Error("启动恢复脚本不可用");
    await cache.put(path, script);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key.startsWith("yiyouxuan-erp-v") && key !== STATIC_CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // 只处理同源请求，跨域 CDN / 外部资源不插手。
  if (url.origin !== self.location.origin) return;
  // API 实时数据：直接放行，永不缓存。
  if (isApi(url)) return;
  // 安装包必须每次从服务器获取最新版本，不进入离线缓存。
  if (url.pathname.startsWith("/downloads/")) return;

  // HashRouter 共用首页。仅缓存已知入口，避免把其他 HTML 当成应用壳。
  const shell = isNavigation(request) && ["/", "/index.html"].includes(url.pathname);
  if (!shell && !url.pathname.startsWith("/assets/") &&
      !["/boot-recovery.js", "/manifest.json", "/apple-touch-icon.png", "/android-icon-192.png", "/android-icon-512.png"].includes(url.pathname)) return;

  const key = shell ? "/" : request;
  const cache = caches.open(STATIC_CACHE).catch(() => null);
  const valid = (response) => usable(response, url.pathname, shell);
  const cached = cache.then((store) => store?.match(key))
    .then((response) => valid(response) ? response : undefined).catch(() => undefined);
  // 带构建哈希的脚本、样式、图片和字体由 URL 标识版本。其他资源仍在后台校验更新。
  const immutable = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(?:js|css|svg|png|webp|avif|jpe?g|gif|woff2?)$/.test(url.pathname) && !url.search;
  const bypass = ["reload", "no-cache", "no-store"].includes(request.cache);
  const network = (async () => {
    if (immutable && !bypass && await cached) return null;
    const first = await fetch(request).catch(() => null);
    if (valid(first)) return first;
    if (first && first.status !== 200 && ![502, 503, 504].includes(first.status)) return first;
    if (await cached) return null;
    await new Promise((resolve) => setTimeout(resolve, 600));
    const retry = await fetch(request, { cache: "reload" }).catch(() => null);
    return retry?.status === 200 && !valid(retry) ? null : retry;
  })();
  event.waitUntil(network.then(async (response) => {
    if (!valid(response) || response.type !== "basic") return;
    const copy = response.clone();
    await (await cache)?.put(key, copy);
  }).catch(() => {}));

  event.respondWith((async () => {
    if (!shell && !bypass) {
      const hit = await cached;
      if (hit) return hit;
    }
    const response = await network;
    if (response && ![502, 503, 504].includes(response.status)) return response;
    const fallback = await cached;
    if (fallback) return fallback;
    if (shell) {
      return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>工作台</title><p>暂时无法连接，网络恢复后将自动重试。</p>
        <a id="offline-retry" href="">重新加载</a><script src="/boot-recovery.js"></script></html>`, {
        status: 503,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        },
      });
    }
    return response || Response.error();
  })());
});
