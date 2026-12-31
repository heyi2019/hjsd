// 在入口模块执行前监听加载错误。仅在应用尚未挂载时允许整页恢复。
(() => {
  // Vite 只给首次插入的样式链接绑定加载回调。保留原节点和层叠顺序，
  // 首次失败时延后通知，重试仍失败则让原错误处理流程接管。
  const retriedStyles = new WeakSet();
  function retryStyle(event) {
    const link = event.target;
    if (!(link instanceof HTMLLinkElement) || link.rel !== "stylesheet" || !link.href || retriedStyles.has(link)) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/assets/") || !url.pathname.endsWith(".css")) return;
    retriedStyles.add(link);
    event.stopImmediatePropagation();
    const retry = () => {
      clearTimeout(timer);
      window.removeEventListener("online", retry);
      if (!link.isConnected || link.href !== url.href) {
        link.dispatchEvent(new Event("error"));
        return;
      }
      const href = link.getAttribute("href");
      link.removeAttribute("href");
      link.setAttribute("href", href);
    };
    const timer = setTimeout(retry, navigator.onLine ? 800 : 10000);
    window.addEventListener("online", retry);
  }
  window.addEventListener("error", retryStyle, true);

  const key = "erp.bootRetryAt";
  function onError(event) {
    const script = event.target;
    if (!(script instanceof HTMLScriptElement) || script.type !== "module" || !script.src) return;
    window.removeEventListener("error", onError, true);
    const root = document.getElementById("root");
    if (!root) return;
    const fallback = document.getElementById("boot-fallback");
    if (root.hasChildNodes() && (!fallback || root.firstChild !== fallback || root.lastChild !== fallback)) return;
    const retry = document.createElement("a");
    retry.href = location.href;
    retry.textContent = "页面加载失败，点击重新加载";
    root.replaceChildren(retry);
    enableRecovery(retry, script.src);
  }
  function enableRecovery(retry, entry) {
    retry.onclick = (e) => {
      e.preventDefault();
      try { sessionStorage.removeItem(key); } catch { /* 手动刷新不依赖存储 */ }
      location.reload();
    };
    let checking = false;
    let delay = 1500;
    let timer;
    async function recover() {
      if (checking) return;
      clearTimeout(timer);
      if (!retry.isConnected || !navigator.onLine) return;
      // 首次重载沿用旧版时间戳。第二次必须等冷却结束，之后只允许手动重试。
      // 入口成功执行后 main.tsx 清除记录，下一次断连可独立恢复。
      let previous;
      try {
        previous = sessionStorage.getItem(key);
      } catch {
        return;
      }
      if (previous === "exhausted") {
        window.removeEventListener("online", recover);
        if (offlineLink) offlineLink.previousElementSibling.textContent = "暂时无法连接，请稍后手动重试。";
        return;
      }
      if (previous !== null) {
        const remaining = Math.min(60000, Number(previous) + 60000 - Date.now());
        if (remaining > 0) {
          timer = setTimeout(recover, remaining);
          return;
        }
      }
      // 浏览器显示在线时网关仍可能故障，先探测失败的资源，再消耗整页重试机会。
      checking = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(entry || "/", { cache: "no-cache", signal: controller.signal });
        const type = response.headers.get("content-type") || "";
        // 发布后旧入口可能已下线，重新获取首页才能拿到新的脚本地址。
        const removed = entry && [404, 410].includes(response.status);
        const valid = entry ? /javascript|ecmascript/i.test(type) : type.includes("text/html");
        if (!removed && (!response.ok || !valid)) throw new Error("unavailable");
      } catch {
        delay = Math.min(delay * 2, 30000);
        timer = setTimeout(recover, delay);
        return;
      } finally {
        clearTimeout(timeout);
        checking = false;
      }
      if (!retry.isConnected) return;
      try {
        sessionStorage.setItem(key, previous === null ? String(Date.now()) : "exhausted");
      } catch {
        // 无法跨刷新记录次数时保留手动入口，避免循环刷新。
        return;
      }
      window.removeEventListener("online", recover);
      location.reload();
    }
    window.addEventListener("online", recover);
    timer = setTimeout(recover, delay);
  }
  const offlineLink = document.getElementById("offline-retry");
  if (offlineLink) enableRecovery(offlineLink);
  else window.addEventListener("error", onError, true);

  // 令牌只用于选择启动资源。登录失效或退出时，组件库仍会按当前主题生成样式。
  const loginStyles = document.getElementById("login-styles");
  let hasToken = false;
  if (loginStyles?.dataset?.src) {
    try { hasToken = Boolean(localStorage.getItem("hj.access-token")); } catch { /* 存储不可用时按登录页处理 */ }
    if (!hasToken) loginStyles.href = loginStyles.dataset.src;
  }

  // 仅下载代码，不执行模块或发起业务请求。权限校验仍由应用入口负责。
  const routes = {
    "#/funds": "funds",
    "#/customers": "customers",
    // AppShell 将根地址重定向到工作台，无需等 React 挂载后再下载。
    "": "workbench",
    "#/": "workbench",
    "#/workbench": "workbench",
    "#/business/ledger": "ledger",
    "#/business/inventory": "inventory",
  };
  const assets = hasToken && document.currentScript?.dataset?.[routes[location.hash]];
  if (assets && !navigator.connection?.saveData
    && !["slow-2g", "2g"].includes(navigator.connection?.effectiveType)) {
    const workbench = routes[location.hash] === "workbench";
    const extra = workbench
      && (!navigator.connection?.effectiveType || navigator.connection.effectiveType === "4g")
      && document.currentScript.dataset.workbenchExtra;
    const files = assets.split(" ");
    if (extra) {
      files.push(...extra.split(" "));
      document.currentScript.dataset.workbenchExpanded = "true";
    }
    const hints = document.createDocumentFragment();
    for (const [index, href] of files.entries()) {
      const link = document.createElement("link");
      // 样式只提前下载，仍由 Vite 在实际挂载时按依赖顺序应用。
      if (href.endsWith(".css")) {
        link.rel = "preload";
        link.as = "style";
      } else link.rel = "modulepreload";
      link.crossOrigin = "";
      link.fetchPriority = workbench && (!extra || index < 5) ? "auto" : "low";
      link.href = href;
      hints.append(link);
    }
    document.head.append(hints);
  }
})();
