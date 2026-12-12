import { useEffect } from "react";
import { getBackendVersion } from "../shared/api/client";
import { appMessage } from "../shared/ui/appFeedback";

const key = "erp-connection";

export function ConnectionNotice() {
  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden";
    let active = true;
    let disconnected = false;
    let checking = false;
    let generation = 0;
    let delay = 3000;
    let timer: number | undefined;

    function schedule() {
      window.clearTimeout(timer);
      if (!active || !disconnected || hidden()) return;
      timer = window.setTimeout(() => {
        delay = Math.min(delay * 2, 30000);
        void check();
      }, delay);
    }

    function warn() {
      if (disconnected) return;
      disconnected = true;
      appMessage.open({ key, type: "warning", content: "连接中断，正在自动重连…", duration: 0 });
    }

    async function check() {
      if (checking || hidden()) return;
      window.clearTimeout(timer);
      checking = true;
      const attempt = generation;
      try {
        await getBackendVersion();
        if (!active || generation !== attempt || !disconnected || hidden()) return;
        disconnected = false;
        delay = 3000;
        appMessage.open({ key, type: "success", content: "连接已恢复", duration: 2 });
        window.dispatchEvent(new Event("erp:connection-restored"));
      } catch {
        if (active && attempt === generation) warn();
      } finally {
        checking = false;
        schedule();
      }
    }

    function offline() {
      generation++;
      if (disconnected) return;
      warn();
      schedule();
    }
    function resume() {
      if (disconnected) void check();
    }
    // 单个接口超时先确认服务状态，避免把慢查询误报为全站断网。
    window.addEventListener("erp:connection-failed", check);
    window.addEventListener("offline", offline);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    if (!navigator.onLine) offline();
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("erp:connection-failed", check);
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      appMessage.destroy(key);
    };
  }, []);
  return null;
}
