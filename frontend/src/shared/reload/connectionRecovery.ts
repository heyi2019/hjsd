import { readExhausted, connectionFailed, connectionRestored, connectionFailureKind, isTransientGateway, probeDelay } from "./recoveryPolicy";

const probePassed = "erp:connection-probe-passed";
// 只记录已确认的恢复，静默健康检查不产生新的重连机会。
let lastRestore: symbol | undefined;

/** 由应用外壳启动一次，返回清理监听和定时器的函数。 */
export function startConnectionRecovery(
  probe: () => Promise<unknown>,
  notify: (state: "disconnected" | "restored") => void,
) {
  const hidden = () => document.visibilityState === "hidden";
  let active = true;
  let disconnected = false;
  let checking = false;
  let pendingResume = false;
  let generation = 0;
  let resumedGeneration = -1;
  let delay: number = probeDelay.initial;
  let timer: number | undefined;
  let silentTimer: number | undefined;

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
    lastRestore = undefined;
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
      if (!active || generation !== attempt) return;
      if (hidden()) {
        pendingResume = true;
        return;
      }
      if (!disconnected && !pendingResume) {
        // 让触发探测的接口先完成错误处理，再通知已登记的只读资料。
        window.clearTimeout(silentTimer);
        silentTimer = window.setTimeout(() => {
          if (!active || generation !== attempt || disconnected) return;
          if (hidden()) pendingResume = true;
          else window.dispatchEvent(new Event(probePassed));
        }, 0);
        return;
      }
      pendingResume = false;
      delay = probeDelay.initial;
      if (disconnected) {
        disconnected = false;
        notify("restored");
      }
      lastRestore = Symbol();
      window.dispatchEvent(new Event(connectionRestored));
    } catch {
      if (active && attempt === generation) warn();
    } finally {
      checking = false;
      // 新一轮联网通知到达时旧探测仍在运行，等它结束再串行补查。
      if (active && attempt !== generation && resumedGeneration === generation && !hidden()) {
        void check();
      } else {
        schedule();
      }
    }
  }

  function offline() {
    generation++;
    if (disconnected) return;
    warn();
    schedule();
  }
  function onFailure() {
    // 已确认断网后共用定时探测，避免其他请求陆续失败时绕过退避。
    if (disconnected) return;
    // 后台请求可能超时而没有触发 offline，等页面可见后再核实连接。
    if (hidden()) pendingResume = true;
    else void check();
  }
  function resume() {
    if (hidden() || (!disconnected && !pendingResume)) return;
    resumedGeneration = generation;
    void check();
  }
  // 单个接口超时先确认服务状态，避免把慢查询误报为全站断网。
  window.addEventListener(connectionFailed, onFailure);
  window.addEventListener("offline", offline);
  window.addEventListener("online", resume);
  window.addEventListener("focus", resume);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", resume);
  if (!navigator.onLine) offline();
  return () => {
    active = false;
    window.clearTimeout(silentTimer);
    window.clearTimeout(timer);
    window.removeEventListener(connectionFailed, onFailure);
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", resume);
    window.removeEventListener("focus", resume);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

/** 每个资料来源独立记录补读机会，连续故障只静默补读一次，真正重连仍可恢复。 */
export function createReferenceRecovery() {
  let retried = false;
  let startedAt: symbol | undefined;
  let tracking = false;
  let cancel: (() => void) | undefined;
  return {
    beginRead() {
      cancel?.();
      tracking = true;
      startedAt = lastRestore;
    },
    reset() { retried = false; },
    cancel() { cancel?.(); },
    wait(error: unknown, retry: () => void) {
      cancel?.();
      if (!connectionFailureKind(error) && !isTransientGateway(error)) return;
      const resume = () => {
        cancel?.();
        retried = true;
        retry();
      };
      const restored = lastRestore;
      const resumeVisible = () => {
        if (cancel === cleanup && lastRestore === restored && document.visibilityState !== "hidden") resume();
      };
      const cleanup = () => {
        document.removeEventListener("visibilitychange", resumeVisible);
        window.removeEventListener("pageshow", resumeVisible);
        window.removeEventListener(connectionRestored, resume);
        window.removeEventListener(probePassed, resume);
        cancel = undefined;
      };
      cancel = cleanup;
      window.addEventListener(connectionRestored, resume);
      // 旧请求可能在重连后才超时。先让调用方完成 finally，再补读仍有效的请求。
      if (tracking && restored && startedAt !== restored) {
        // 超时可能发生在后台，保留这次机会直到页面重新可见或请求失效。
        document.addEventListener("visibilitychange", resumeVisible);
        window.addEventListener("pageshow", resumeVisible);
        queueMicrotask(resumeVisible);
      }
      if (!retried && !readExhausted(error)) window.addEventListener(probePassed, resume);
    },
  };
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
