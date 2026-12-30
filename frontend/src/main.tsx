import { AppProviders } from "./app/AppProviders";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { ConnectionNotice } from "./app/ConnectionNotice";
import { AppShell, warmWorkbenchModules } from "./app/AppShell";
import { initialProfile } from "./app/bootProfile";
import { SessionProvider } from "./shared/state/session";
// 入口模块及依赖已加载成功，下一次独立断连可以再次自动恢复。
try {
  sessionStorage.removeItem("erp.bootRetryAt");
} catch {
  // 隐私模式下不依赖存储启动。
}

// 在 React 首次挂载前执行已预载的工作台模块，数据仍由会话校验后读取。
if (initialProfile && location.hash === "#/workbench" && document.querySelector("script[data-workbench-expanded]")) {
  warmWorkbenchModules();
}

createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <AppProviders>
      <ConnectionNotice />
      <SessionProvider initialProfile={initialProfile}><AppShell /></SessionProvider>
    </AppProviders>
  </HashRouter>,
);

// PWA 离线兜底：仅生产环境注册，dev 下不注册避免缓存旧资源干扰调试。
// 注册失败（私有模式 / 不支持）静默降级，不影响主流程。
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
