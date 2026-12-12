// 在入口模块执行前监听加载错误。仅在应用尚未挂载时允许整页恢复。
(() => {
  const key = "erp.bootRetryAt";
  function onError(event) {
    const script = event.target;
    if (!(script instanceof HTMLScriptElement) || script.type !== "module" || !script.src) return;
    window.removeEventListener("error", onError, true);
    const root = document.getElementById("root");
    if (!root || root.hasChildNodes()) return;
    const retry = document.createElement("a");
    retry.href = location.href;
    retry.textContent = "页面加载失败，点击重新加载";
    retry.onclick = (e) => {
      e.preventDefault();
      location.reload();
    };
    root.append(retry);
    function recover() {
      if (!retry.isConnected || !navigator.onLine) return;
      try {
        const now = Date.now();
        if (now - Number(sessionStorage.getItem(key)) < 60000) return;
        sessionStorage.setItem(key, String(now));
      } catch {
        // 无法跨刷新记录次数时保留手动入口，避免循环刷新。
        return;
      }
      location.reload();
    }
    window.addEventListener("online", recover, { once: true });
    setTimeout(recover, 1500);
  }
  window.addEventListener("error", onError, true);
})();
