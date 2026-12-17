import { waitForConnection } from "../reload/connectionRecovery";
import { confirmationDelay, confirmationTimeout } from "../reload/recoveryPolicy";
import { startConnectionTrace } from "./connectionDiagnostics";
import type { CacheAwareRequestConfig } from "./getCache";
import { encodeJsonBody, jsonBodyConfig } from "./jsonBody";
import { api, captureApiSession, normalizeError } from "./client";

/** 仅对支持幂等的写接口设置请求头，键由操作草稿持有。 */
export function idempotencyConfig(key: string) {
  if (!key?.trim()) throw new Error("缺少操作草稿键");
  return { headers: { "Idempotency-Key": key } };
}

/** 仅用于服务端已实现只读核单的登记接口。 */
export function postWithConfirmation<T>(
  path: string, data: object | string, key: string,
  valid: (result: T) => boolean = result => {
    const id = (result as { id?: number }).id;
    return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  },
): Promise<T> {
  const config = { ...jsonBodyConfig, headers: { ...jsonBodyConfig.headers, ...idempotencyConfig(key).headers }, traceAfterConfirmation: true };
  const trace = startConnectionTrace({ method: "post", url: path });
  const sameSession = captureApiSession();
  // 这些登记接口只接受 JSON。提交和核单共用独立快照，避免等待期间表单变动。
  const snapshot = typeof data === "string" ? data : encodeJsonBody(data);
  return api.post<T>(path, snapshot, config).then(response => response.data, async (error: unknown) => {
    if (normalizeError(error).code !== "WRITE_RESULT_UNKNOWN") {
      trace?.(error, 0, false);
      throw error;
    }
    let confirmed = false;
    try {
      if (!sameSession()) throw error;
      await waitForConnection(confirmationDelay);
      if (!navigator.onLine || !sameSession()) throw error;
      // 只读核对使用请求体，避免把业务内容和请求键放进 URL。绝不重发原写入。
      const result = await api.post<T | null>(path + "/confirmation", snapshot, {
        ...config, timeout: confirmationTimeout, readOnlyPost: true,
      } as CacheAwareRequestConfig).catch(() => null);
      if (!sameSession() || !result?.data || !valid(result.data)) throw error;
      confirmed = true;
      return result.data;
    } finally {
      trace?.(error, 0, confirmed ? "confirmed" : "unconfirmed");
    }
  });
}
