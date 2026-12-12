import { connectionFailed, connectionRestored, connectionFailureKind, probeDelay } from "./recoveryPolicy";

/** 由应用外壳启动一次，返回清理监听和定时器的函数。 */
export function startConnectionRecovery(
  probe: () => Promise<unknown>,
  notify: (state: "disconnected" | "restored") => void,
) {
  const hidden = () => document.visibilityState === "hidden";
  let active = true;
  let disconnected = false;
  let checking = false;
  let generation = 0;
  let delay: number = probeDelay.initial;
  let timer: number | undefined;

  function schedule() {
    window.clearTimeout(timer);
    if (!active || !disconnected || hidden()) return;
    timer = window.setTimeout(() => {
      delay = Math.min(delay * 2, probeDelay.maximum);
      void check();
    }, delay);
  }

  function warn() {
    if (disconnected) return;
    disconnected = true;
    notify("disconnected");
  }

  async function check() {
    if (checking || hidden()) return;
    window.clearTimeout(timer);
    checking = true;
    const attempt = generation;
    try {
      await probe();
      if (!active || generation !== attempt || !disconnected || hidden()) return;
      disconnected = false;
      delay = probeDelay.initial;
      notify("restored");
      window.dispatchEvent(new Event(connectionRestored));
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
  window.addEventListener(connectionFailed, check);
  window.addEventListener("offline", offline);
  window.addEventListener("online", resume);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  if (!navigator.onLine) offline();
  return () => {
    active = false;
    window.clearTimeout(timer);
    window.removeEventListener(connectionFailed, check);
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", resume);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

/** 仅补读断网或超时的资料，恢复通知消费一次，切换来源或手动刷新时取消。 */
export function retryReferenceOnReconnect(error: unknown, retry: () => void) {
  if (!connectionFailureKind(error)) return;
  window.addEventListener(connectionRestored, retry, { once: true });
  return () => window.removeEventListener(connectionRestored, retry);
}

/** 在线按策略延时，断网时最多等到上限。等待结束后由调用方决定能否继续。 */
export function waitForConnection(delay: { online: number; offline: number }): Promise<void> {
  const ms = navigator.onLine ? delay.online : delay.offline;
  if (ms === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    window.addEventListener("online", done);
  });
}
