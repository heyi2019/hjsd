/* 宜游轩 ERP Service Worker
 * 目标单一：弱网/断网时兜底静态资源与页面壳，让应用可打开、可复用已缓存界面。
 * 铁律：绝不缓存 /api/ 数据（数据实时性 + 登录态），API 一律 network-only 直放行。
 *
 * 缓存策略：
 *   - 导航请求（index.html 壳）  ：network-first，失败回退缓存壳。
 *   - 静态资源（构建产物/图标/字体）：stale-while-revalidate。
 *   - /api/ 与跨域请求            ：不拦截、不缓存。
 *
 * 更新机制：CACHE_VERSION 变化 → activate 时清除旧版本缓存（skipWaiting + claim 立即接管）。
 */
// 与仓库根 VERSION（主前端）对齐；发布新版本时同步 +1，使旧缓存随 activate 失效。
const CACHE_VERSION = "yiyouxuan-erp-v1.4.6";
const STATIC_CACHE = `${CACHE_VERSION}-static`;

const isApi = (url) => url.pathname.startsWith("/api/");
const isNavigation = (request) => request.mode === "navigate";

self.addEventListener("install", () => {
  self.skipWaiting();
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
  const cached = cache.then((store) => store?.match(key)).catch(() => undefined);
  const network = fetch(request).catch(() => null);
  event.waitUntil(network.then(async (response) => {
    if (response?.status !== 200 || response.type !== "basic" || response.redirected) return;
    if (shell && !response.headers.get("content-type")?.includes("text/html")) return;
    const copy = response.clone();
    await (await cache)?.put(key, copy);
  }).catch(() => {}));

  event.respondWith((async () => {
    if (!shell) {
      const hit = await cached;
      if (hit) return hit;
    }
    const response = await network;
    if (response && ![502, 503, 504].includes(response.status)) return response;
    const fallback = await cached;
    if (fallback) return fallback;
    // 首次受控导航可能尚未缓存页面，短暂断连时再尝试一次。
    await new Promise((resolve) => setTimeout(resolve, 600));
    return fetch(request).catch(() => response || Response.error());
  })());
});
