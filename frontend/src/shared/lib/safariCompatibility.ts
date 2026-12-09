/** Safari 脚本加载与缓存恢复配置；同源脚本恢复方式也适用于其他浏览器。 */
const SAFARI_COMPATIBILITY = {
  assetPrefix: "/assets/",
  maxScriptsToRefresh: 8,
  refreshTimeoutMs: 2000,
} as const;

export function isSafariScriptMimeError(description: string): boolean {
  return /is not a valid JavaScript MIME type/i.test(description);
}

/** Safari 可能在重新加载后继续复用失败的脚本；先重新验证近期同源脚本。 */
export async function refreshSafariScriptCache(): Promise<void> {
  let urls: string[];
  try {
    if (typeof window.fetch !== "function") return;
    const origin = new URL(window.location.href).origin;
    const scripts: string[] = [];
    const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"][href]'), (link) => link.href);
    let entries: string[] = [];
    try {
      if (typeof window.performance.getEntriesByType === "function") {
        entries = window.performance.getEntriesByType("resource").map((entry) => entry.name);
      }
    } catch { /* 性能记录不可用时仍使用预加载链接。 */ }
    for (const name of [...links, ...entries]) {
      try {
        const url = new URL(name, window.location.href);
        if (url.origin === origin && url.pathname.startsWith(SAFARI_COMPATIBILITY.assetPrefix) && url.pathname.endsWith(".js")) {
          scripts.push(url.href);
        }
      } catch { /* 忽略无法解析的资源地址。 */ }
    }
    urls = [...new Set(scripts.reverse())].slice(0, SAFARI_COMPATIBILITY.maxScriptsToRefresh);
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
