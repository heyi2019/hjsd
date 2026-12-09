/** Safari 脚本加载与缓存恢复配置；同源脚本恢复方式也适用于其他浏览器。 */
const SAFARI_COMPATIBILITY = {
  assetPrefix: "/assets/",
  maxScriptsToRefresh: 8,
  maxUnknownScriptsToRefresh: 32,
  refreshTimeoutMs: 2000,
} as const;
const FAILED_PRELOAD_ATTRIBUTE = "data-safari-preload-failed";
const recentPreloadBatches: HTMLLinkElement[][] = [];

// Safari 的 404 模块异常不带地址，预加载 link 的 error 事件会给出失败资源。
if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("error", (event) => {
    const target = event.target;
    if (target instanceof HTMLLinkElement && target.rel === "modulepreload") {
      target.setAttribute(FAILED_PRELOAD_ATTRIBUTE, "true");
    }
  }, true);

  // 旧版 Safari 的 MIME 错误既不含地址，也不触发 link error；保留最近的动态预加载批次。
  if (typeof MutationObserver !== "undefined" && document.head) {
    new MutationObserver((records) => {
      const links = records.flatMap((record) => Array.from(record.addedNodes))
        .filter((node): node is HTMLLinkElement => node instanceof HTMLLinkElement && node.rel === "modulepreload");
      if (!links.length) return;
      recentPreloadBatches.push(links.slice(0, SAFARI_COMPATIBILITY.maxUnknownScriptsToRefresh));
      if (recentPreloadBatches.length > 4) recentPreloadBatches.shift();
    }).observe(document.head, { childList: true });
  }
}

export function isSafariScriptMimeError(description: string): boolean {
  return /is not a valid JavaScript MIME type/i.test(description);
}

/** Safari 可能在重新加载后继续复用失败的脚本；优先重新验证出错资源。 */
export async function refreshSafariScriptCache(error?: Error | null): Promise<void> {
  let urls: string[];
  try {
    if (typeof window.fetch !== "function") return;
    const origin = new URL(window.location.href).origin;
    const scripts: string[] = [];
    const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"][href]'), (link) => link.href);
    const failedLinks = Array.from(document.querySelectorAll<HTMLLinkElement>(`link[rel="modulepreload"][${FAILED_PRELOAD_ATTRIBUTE}][href]`), (link) => link.href);
    const errorUrls = error?.message.match(/https?:\/\/[^\s'"<>]+/g) ?? [];
    const unknownMimeFailure = isSafariScriptMimeError(error?.message ?? "") && errorUrls.length === 0;
    const batches = unknownMimeFailure
      ? recentPreloadBatches.slice().reverse().map((batch) => batch.filter((link) => link.isConnected).map((link) => link.href))
      : [];
    let entries: string[] = [];
    try {
      if (typeof window.performance.getEntriesByType === "function") {
        entries = window.performance.getEntriesByType("resource").map((entry) => entry.name);
      }
    } catch { /* 性能记录不可用时仍使用预加载链接。 */ }
    const candidates = [
      ...errorUrls.slice(0, SAFARI_COMPATIBILITY.maxScriptsToRefresh),
      ...failedLinks.reverse().slice(0, SAFARI_COMPATIBILITY.maxScriptsToRefresh),
      ...batches.map((batch) => batch[0]).filter(Boolean),
      ...batches.flat(),
      ...[...links, ...entries].reverse(),
    ];
    for (const name of candidates) {
      try {
        const url = new URL(name, window.location.href);
        if (url.origin === origin && url.pathname.startsWith(SAFARI_COMPATIBILITY.assetPrefix) && url.pathname.endsWith(".js")) {
          scripts.push(url.href);
        }
      } catch { /* 忽略无法解析的资源地址。 */ }
    }
    urls = [...new Set(scripts)].slice(0, unknownMimeFailure
      ? SAFARI_COMPATIBILITY.maxUnknownScriptsToRefresh : SAFARI_COMPATIBILITY.maxScriptsToRefresh);
  } catch {
    return;
  }
  if (!urls.length) return;
  let timer: number | undefined;
  try {
    await Promise.race([
      Promise.allSettled(urls.map((url) => window.fetch(url, { cache: "reload" }).then((response) => response.arrayBuffer()))),
      new Promise<void>((resolve) => { timer = window.setTimeout(resolve, SAFARI_COMPATIBILITY.refreshTimeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}
