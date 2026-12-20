// 只在本机 ERP 工作台内创建助手。页面不能指定目标 URL、任务、正文或发布动作。
(() => {
  if (window !== top || !["http://127.0.0.1:5188", "http://localhost:5188"].includes(location.origin)) return;
  const inWorkbench = () => location.pathname === "/" && /^#\/workbench\/weibo\/?(?:\?|$)/.test(location.hash);
  const mount = () => document.getElementById("yyx-weibo-publisher");
  const entry = chrome.runtime.getURL("erp.html");
  let panel;
  let token;
  const theme = () => {
    const mode = document.documentElement.dataset.theme;
    if (panel?.isConnected && (mode === "dark" || mode === "light")) {
      panel.contentWindow.postMessage({ type: "yyx:theme", mode }, new URL(entry).origin);
    }
  };
  const observer = new MutationObserver(theme);

  window.addEventListener("yyx:weibo:connect", () => {
    const host = mount();
    if (!host || !inWorkbench() || panel?.isConnected) return;
    token = crypto.randomUUID();
    panel = document.createElement("iframe");
    panel.title = "微博铺货助手";
    panel.src = entry + "#" + token;
    host.replaceChildren(panel);
  });
  window.addEventListener("hashchange", () => {
    if (!inWorkbench()) {
      observer.disconnect();
      panel?.remove();
    }
  });

  // 内嵌页通过扩展内部通道核对当前标签页，只通知 ERP 连接状态。
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.url?.split("#")[0] !== entry ||
        !panel?.isConnected || panel.parentElement !== mount() || !inWorkbench() ||
        message?.token !== token || panel.src !== entry + "#" + token) return;
    if (message.type === "weibo:ready") {
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      theme();
      panel.parentElement.dispatchEvent(new Event("yyx:weibo:ready"));
    }
    if (message.type === "weibo:check" || message.type === "weibo:ready") respond(true);
  });
})();
