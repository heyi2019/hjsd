import { wechatApi } from "./wechat.api";

// 浏览器端到端测试使用独立端口，避免连接或占用员工正在使用的助手。
const e2ePort = Number(window.location.port) + 10_000;
const bridgePort = import.meta.env.MODE === "e2e" && e2ePort > 10_000 && e2ePort <= 65_535 ? e2ePort : 28_761;
const BRIDGE = `http://127.0.0.1:${bridgePort}`;
export type CollectorSession = { username: string; display_name: string; is_group: boolean; contact_only: boolean; labels: string[]; last_timestamp?: number | null; synced_until?: string | null };
export type CollectorJob = { status: "IDLE" | "RUNNING" | "WAITING_CONFIRMATION" | "COMPLETE" | "PARTIAL" | "FAILED"; message: string; count?: number; account?: string; sync_times?: Record<string, string | null>; confirmation?: { id: string; chat: string; source: string; filename: string } };

class CollectorUnavailableError extends Error {}
export class CollectorOfflineError extends Error {}
export class CollectorExpiredError extends CollectorUnavailableError {}

async function local<T>(path: string, body?: object, session?: string, options?: { signal?: AbortSignal; timeout?: number }): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options?.signal?.aborted) controller.abort();
  options?.signal?.addEventListener("abort", cancel, { once: true });
  const timeout = window.setTimeout(cancel, options?.timeout ?? 250_000);
  try {
    const headers: Record<string, string> = {};
    if (body) headers["Content-Type"] = "application/json";
    if (session) headers["X-Collector-Session"] = session;
    let response: Response;
    try {
      response = await fetch(BRIDGE + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, credentials: "omit", cache: "no-store", signal: controller.signal });
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      throw new CollectorUnavailableError("助手连接已断开，请重新点击“连接微信”。");
    }
    const data: unknown = await response.json();
    if (response.status === 503) throw new CollectorOfflineError("ERP 暂时不可用，请检查网络。");
    if (response.status === 401 && path !== "/bind") {
      const expired = typeof data === "object" && data !== null && "error" in data && String(data.error).includes("授权已过期");
      throw new CollectorExpiredError(expired ? "助手授权已过期，请点击「连接微信」重新授权。" : "网页连接已失效，请重新连接微信。");
    }
    if (!response.ok) throw new Error(typeof data === "object" && data !== null && "error" in data && typeof data.error === "string" ? data.error : "本机助手连接失败");
    return data as T;
  } finally { window.clearTimeout(timeout); options?.signal?.removeEventListener("abort", cancel); }
}

export const collectorBridge = {
  isExpired(error: unknown): boolean { return error instanceof CollectorExpiredError; },
  isOffline(error: unknown): boolean { return error instanceof CollectorOfflineError; },
  isUnavailable(error: unknown): boolean { return error instanceof CollectorUnavailableError; },
  async probe(signal?: AbortSignal): Promise<boolean> {
    try {
      const status = await local<{ challenge: string; proof: string }>("/status", undefined, undefined, { signal, timeout: 2000 });
      return typeof status.challenge === "string" && /^[A-Za-z0-9_-]{43}$/.test(status.challenge) && typeof status.proof === "string" && Boolean(status.proof);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof CollectorOfflineError) throw error;
      return false;
    }
  },
  async waitUntilAvailable(signal: AbortSignal, timeout = 120_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (signal.aborted) throw new DOMException("已取消", "AbortError");
      try {
        if (await this.probe(signal)) return;
      } catch (error) {
        if (!(error instanceof CollectorOfflineError)) throw error;
        if (deadline - Date.now() <= 1000) throw error;
      }
      await new Promise<void>((resolve, reject) => {
        const cancel = () => { window.clearTimeout(timer); reject(new DOMException("已取消", "AbortError")); };
        const timer = window.setTimeout(() => { signal.removeEventListener("abort", cancel); resolve(); }, 1000);
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
      });
    }
    throw new Error("未能连接助手，请检查是否已安装、运行并完成网页授权。");
  },
  launch(): void {
    const link = document.createElement("a");
    link.href = `yiyouxuan-wechat://open?server=${encodeURIComponent(window.location.origin)}`;
    link.style.display = "none";
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); }
  },
  async connect(): Promise<string> {
    const status = await local<{ challenge: string; proof: string }>("/status", undefined, undefined, { timeout: 9500 });
    if (!/^[A-Za-z0-9_-]{43}$/.test(status.challenge) || typeof status.proof !== "string" || !status.proof || status.proof.length > 4096) throw new Error("助手连接证明无效");
    await wechatApi.verifyCollectorBridge(status.proof, status.challenge);
    const grant = await wechatApi.issueCollectorGrant(status.challenge);
    const result = await local<{ session: string }>("/bind", { code: grant.code });
    if (typeof result.session !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(result.session)) throw new Error("助手连接结果无效");
    return result.session;
  },
  command<T>(session: string, command: string, data: object = {}) { return local<T>("/command", { command, data }, session); },
};
