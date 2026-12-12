// 应用启动后的恢复策略。入口脚本和 Service Worker 在应用加载前独立运行。
export const connectionFailed = "erp:connection-failed";
export const connectionRestored = "erp:connection-restored";
export const probeDelay = { initial: 3000, maximum: 30000 } as const;
export const moduleRetryDelay = { online: 800, offline: 10000 } as const;

export const confirmationDelay = { online: 0, offline: 5000 } as const;
export const confirmationTimeout = 3000;

const readDelays = [500, 1500] as const;
export const readRetryTimeout = 3000;

export function connectionFailureKind(error: unknown): "network" | "timeout" | null {
  const code = (error as { code?: string } | null)?.code;
  if (code === "ERR_NETWORK") return "network";
  return code === "ECONNABORTED" || code === "ETIMEDOUT" ? "timeout" : null;
}

// 仅供允许重试的 GET 使用。超时只在第一次失败时补读，避免慢接口长时间阻塞。
export function readRetryDelay(error: unknown, attempt: number): number | undefined {
  const kind = connectionFailureKind(error);
  if (!kind || (kind === "timeout" && attempt !== 0)) return undefined;
  return readDelays[attempt];
}
