// 应用启动后的恢复策略。入口脚本和 Service Worker 在应用加载前独立运行。
export const connectionFailed = "erp:connection-failed";
export const connectionRestored = "erp:connection-restored";
export const probeDelay = { initial: 3000, maximum: 30000 } as const;
export const moduleRetryDelay = { online: 800, offline: 10000 } as const;

export const confirmationDelay = { online: 0, offline: 5000 } as const;
export const confirmationTimeout = 3000;

// 同一读取的错误会经过预读交接和页面恢复。只标记耗尽补读的请求，不缓存失败结果。
const exhausted = new WeakSet<object>();
export function markReadExhausted(error: object) { exhausted.add(error); }
export function readExhausted(error: unknown) {
  return typeof error === "object" && error !== null && exhausted.has(error);
}

const readDelays = [500, 1500] as const;
export const readRetryTimeout = 3000;

// 网关无业务错误码时才允许补读，带明确拒绝原因的响应交由页面处理。
export function isTransientGateway(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { code?: unknown } } } | null)?.response;
  return !!response && [502, 503, 504].includes(response.status ?? 0) && !response.data?.code;
}

export function connectionFailureKind(error: unknown): "network" | "timeout" | null {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_NETWORK") return "network";
  return code === "ECONNABORTED" || code === "ETIMEDOUT" ? "timeout" : null;
}

// 仅供允许重试的 GET 使用。超时只在第一次失败时补读，避免慢接口长时间阻塞。
export function readRetryDelay(error: unknown, attempt: number): number | undefined {
  if (isTransientGateway(error)) return attempt === 0 ? readDelays[0] : undefined;
  if (error && typeof error === "object" && "response" in error && error.response) return undefined;
  const kind = connectionFailureKind(error);
  if (!kind || (kind === "timeout" && attempt !== 0)) return undefined;
  return readDelays[attempt];
}
