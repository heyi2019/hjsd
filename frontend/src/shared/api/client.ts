import { requestTeamId, type TeamChoice } from "./teamSelection";
import { connectionFailed, connectionFailureKind, isTransientGateway } from "../reload/recoveryPolicy";
import axios, { type AxiosResponse } from "axios";
import { installGetCache, type CacheAwareRequestConfig } from "./getCache";
import { confirmDuplicatePayment, finishWrite, prepareWrite, type DraftRequest } from "./writeDraft";
import { trackPageLoadRequest } from "../lib/pageLoadTiming";

/** 后端基址：本地联调 8123（8000 被 Docker 占用）；后端绑 0.0.0.0，局域网可直连。 */
export const API_BASE = import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:8123/api";

/** dev 直通用户：后端以 `X-Dev-User` 识别；切换角色即可验证权限显隐。 */
export const DEV_USER_KEY = "hj.dev-user";
export const ACCESS_TOKEN_KEY = "hj.access-token";

let authGeneration = 0;

export function currentDevUser(): string {
  return localStorage.getItem(DEV_USER_KEY) || "admin";
}

export function setDevUser(user: string): void {
  if (currentDevUser() !== user) authGeneration += 1;
  localStorage.setItem(DEV_USER_KEY, user);
}

export const api = axios.create({ baseURL: API_BASE, timeout: 15_000 });
api.interceptors.request.use((config) => {
  const token = import.meta.env.DEV ? null : localStorage.getItem(ACCESS_TOKEN_KEY);
  if (!config.headers.has("Authorization")) {
    if (token) config.headers.Authorization = `Bearer ${token}`;
    else config.headers["X-Dev-User"] = currentDevUser();
  }
  const teamId = requestTeamId();
  if (teamId) config.headers.set("X-Team-Id", String(teamId));
  prepareWrite(config, captureApiSession());
  return config;
});

// 注册在缓存拦截器之前，使计时包装最终实际使用的 adapter，包括缓存和并发去重。
api.interceptors.request.use((config) => {
  const finish = trackPageLoadRequest();
  if (!finish) return config;
  try {
    const adapter = axios.getAdapter(config.adapter ?? api.defaults.adapter);
    config.adapter = async (requestConfig) => {
      try {
        const response = await adapter(requestConfig);
        finish(false);
        return response;
      } catch (error) {
        finish(true);
        throw error;
      }
    };
    return config;
  } catch (error) {
    finish(true);
    throw error;
  }
});

const { clearApiCache, capturePrefetch, peekFreshGet, captureReadScope } = installGetCache(api, API_BASE, ACCESS_TOKEN_KEY, currentDevUser);
export { clearApiCache, capturePrefetch, peekFreshGet, captureReadScope };

export type SessionUser = {
  id: number;
  username: string;
  employee_code?: string | null;
  role: string;
  role_name?: string | null;
  display_name: string;
  permissions?: string[] | null;
  team_ids?: number[];
  pool_ids?: number[];
  team_choices?: TeamChoice[];
  owner_scope?: "SELF" | "TEAM" | "ALL";
  must_change_password?: boolean;
};

/** 防止断网等待期间退出或切换账号后，继续核对上一会话的提交。 */
export function captureApiSession() {
  const generation = authGeneration;
  const identity = () => import.meta.env.DEV ? currentDevUser() : localStorage.getItem(ACCESS_TOKEN_KEY);
  const owner = identity();
  const teamId = requestTeamId();
  return () => generation === authGeneration && owner === identity() && teamId === requestTeamId();
}

export async function login(username: string, password: string) {
  const generation = ++authGeneration;
  const response = await api.post<{ access_token: string; user: SessionUser }>("/auth/login", { username, password });
  if (generation !== authGeneration) throw new Error("登录请求已失效，请重试");
  localStorage.setItem(ACCESS_TOKEN_KEY, response.data.access_token);
  clearApiCache();
  return response.data.user;
}

export async function currentUser(): Promise<SessionUser> {
  // 只读身份由 Authorization 或开发用户头校验。跳过异步 Cookie 读取，让身份请求先于页面分包发出。
  return (await api.get<SessionUser>("/auth/me", {
    bypassCache: true, withXSRFToken: false,
  } as CacheAwareRequestConfig)).data;
}

/** 启动/登录前置检查：确认后端和数据库已就绪。 */
export async function checkBackendHealth(): Promise<void> {
  await api.get("/health", { timeout: 3_000, bypassCache: true } as CacheAwareRequestConfig);
}

// 版本提醒和断线恢复可能同时收到前台事件，只共享进行中的健康检查。
let versionCheck: Promise<string> | undefined;
export function getBackendVersion(): Promise<string> {
  return versionCheck ??= fetchBackendVersion().finally(() => { versionCheck = undefined; });
}

async function fetchBackendVersion(): Promise<string> {
  const { data } = await api.get<{ app_version: string }>("/health", { timeout: 3_000, bypassCache: true } as CacheAwareRequestConfig);
  if (typeof data?.app_version !== "string" || !data.app_version.trim()) {
    throw new Error("无法确认系统版本，请稍后重试");
  }
  return data.app_version;
}

export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  if (!oldPassword.trim()) throw new Error("当前密码不能为空");
  const token = localStorage.getItem(ACCESS_TOKEN_KEY);
  const generation = authGeneration;
  const body = { old_password: oldPassword, new_password: newPassword };
  // 会话安全操作不能沿用普通请求的 15 秒等待；失败或旧密码错误时应尽快回到可重试状态。
  const response = await api.post<{ access_token?: string }>("/auth/change-password", body, { timeout: 5_000 });
  if (token && generation === authGeneration && localStorage.getItem(ACCESS_TOKEN_KEY) === token) {
    if (!response.data?.access_token) throw new Error("改密成功但未能更新登录凭证，请重新登录");
    localStorage.setItem(ACCESS_TOKEN_KEY, response.data.access_token);
    clearApiCache();
  }
}

export async function changeUsername(username: string, currentPassword: string): Promise<SessionUser> {
  const token = localStorage.getItem(ACCESS_TOKEN_KEY);
  const generation = authGeneration;
  const { data } = await api.post<{ access_token: string; user: SessionUser }>("/auth/change-username", {
    username, current_password: currentPassword,
  });
  if (generation === authGeneration && token && localStorage.getItem(ACCESS_TOKEN_KEY) === token) {
    localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
  }
  return data.user;
}

export async function logout(): Promise<void> {
  authGeneration += 1;
  const token = localStorage.getItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  clearApiCache();
  await api.post("/auth/logout", undefined, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
}


/** 后端不可达标记：页面据此显示「连接失败」横幅，而不是静默渲染空态。
 *  典型场景：后端未启动 / 端口错 / CORS 预检被拒 —— 三者都表现为 response 为空。 */
let lastNetworkFailure: { url: string; reason: string } | null = null;

// 连接中断或网关丢失响应时，服务端事务可能已经提交。
function uncertainWrite(error: unknown) {
  if (!axios.isAxiosError(error) || axios.isCancel(error) || !error.config) return false;
  const { method, url, readOnlyPost } = error.config as CacheAwareRequestConfig;
  if (method?.toLowerCase() === "post" && readOnlyPost) return false;
  if (!/^(post|put|patch|delete)$/i.test(method ?? "") || url?.startsWith("/auth/")) return false;
  if (error.response) return isTransientGateway(error);
  return connectionFailureKind(error) !== null;
}

api.interceptors.response.use(
  (response: AxiosResponse) => {
    lastNetworkFailure = null;
    const config = response.config as CacheAwareRequestConfig;
    const method = config?.method?.toUpperCase() ?? "GET";
    const isRead = method === "GET" || (method === "POST" && config.readOnlyPost);
    if (!config?.readOnlyPost || response.data) finishWrite(response.config);
    if (!isRead && response.status >= 200 && response.status < 300) {
      // 工作台同步明确没有任何变更时，保留并行加载的表单和人员。异常回包仍按写入处理。
      const unchanged = method === "POST" && config.url === "/notifications/sync-reminders"
        && response.data?.created === 0
        && (response.data.updated === undefined || response.data.updated === 0)
        && (response.data.resolved === undefined || response.data.resolved === 0);
      if (!unchanged) clearApiCache();
    }
    return response;
  },
  async (error) => {
    const data = axios.isAxiosError(error) ? error.response?.data : null;
    const request = axios.isAxiosError(error) ? error.config as DraftRequest | undefined : undefined;
    if (request?.draftSlot && request.draftSession?.() && error.response?.status === 409) {
      if (data?.code === "TRANSACTION_ROLLED_BACK" && !request.retryAfterRollback
          && !request.url?.startsWith("/wechat/") && !request.url?.startsWith("/artwork/")) {
        return api.request({ ...request, retryAfterRollback: true } as DraftRequest);
      }
      if (data?.code === "POSSIBLE_DUPLICATE" && typeof data.details?.confirmation === "string"
          && !request.headers.has("X-Duplicate-Confirmation")) {
        if (await confirmDuplicatePayment(data.message) && request.draftSession()) {
          request.headers.set("X-Duplicate-Confirmation", data.details.confirmation);
          return api.request(request);
        }
      }
    }
    // 已记录失败的模型请求有明确终态。断连及无业务码的网关错误仍须保留草稿。
    const analysisFailed = error.response?.status === 502 && data?.code === "WECHAT_ANALYSIS_FAILED";
    if (request && (error.response?.status < 500 || analysisFailed) && !request.url?.endsWith("/confirmation")) {
      finishWrite(request);
    }
    if (data instanceof Blob && data.type.toLowerCase().includes("json")) {
      try {
        const text = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(data);
        });
        error.response!.data = JSON.parse(text);
      } catch {
        // 非法错误响应保留原始异常，由统一错误处理兜底。
      }
    }
    // 核对结果必须走网络，失效提交前的缓存及仍在途的旧查询。
    if (uncertainWrite(error)) clearApiCache();
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      const payload = error.response.data as { code?: string; message?: string } | undefined;
      const token = localStorage.getItem(ACCESS_TOKEN_KEY);
      const sentAuth = new axios.AxiosHeaders(error.config?.headers).get("Authorization");
      const path = String(error.config?.url ?? "");
      const excluded = path.endsWith("/auth/login") || path.endsWith("/auth/logout")
        || (path.endsWith("/auth/change-password") && payload?.code !== "SESSION_INVALIDATED" && payload?.code !== "TOKEN_EXPIRED");
      if (token && sentAuth === `Bearer ${token}` && !excluded) {
        authGeneration += 1;
        localStorage.removeItem(ACCESS_TOKEN_KEY);
        clearApiCache();
        window.dispatchEvent(new CustomEvent("erp:session-expired", { detail: { message: payload?.message || "登录已失效，请重新登录" } }));
      }
    }
    if (axios.isAxiosError(error) && !axios.isCancel(error) && isTransientGateway(error)
      && error.config?.method?.toLowerCase() === "get") {
      window.dispatchEvent(new Event(connectionFailed));
    }
    if (axios.isAxiosError(error) && !error.response && !axios.isCancel(error)) {
      const url = String(error.config?.url ?? "");
      lastNetworkFailure = {
        url,
        reason: connectionFailureKind(error) === "timeout" ? "请求超时" : "无法连接后端",
      };
      if (connectionFailureKind(error)) {
        window.dispatchEvent(new Event(connectionFailed));
      }
      // 便于在浏览器控制台直接定位，不必翻 Network 面板。
      console.error(
        `[API] 后端不可达：${lastNetworkFailure.reason} ${API_BASE}${url}` +
          (error.message ? ` (${error.message})` : ""),
      );
    }
    return Promise.reject(error);
  },
);

/** 读取当前后端连接状态；无失败记录或已恢复时返回 null。 */
function backendConnectionError(): string | null {
  if (!lastNetworkFailure) return null;
  return `${lastNetworkFailure.reason}：${API_BASE}${lastNetworkFailure.url}。` +
    "请确认后端已启动且端口正确；若页面数据为空但无报错，通常是 CORS 拒绝了本端口。";
}

/** 从 axios 错误里抽出 v1 统一错误体。 */
export interface NormalizedError {
  details?: Record<string, unknown>;
  message: string;
  code?: string;
}

export function normalizeError(error: unknown): NormalizedError {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as
      | { code?: string; message?: string; details?: Record<string, unknown> }
      | undefined;

    if (uncertainWrite(error)) {
      const protectedDraft = new axios.AxiosHeaders(error.config?.headers).get("Idempotency-Key");
      return {
        code: "WRITE_RESULT_UNKNOWN",
        message: protectedDraft
          ? "提交结果待确认。请先核对记录，勿新建重复单据。如需重试，请在原表单中保持内容不变。"
          : "提交结果待确认。请勿重复提交，连接恢复后请先核对最新记录。",
      };
    }

    // 已知的服务依赖错误有明确业务提示；未知 5xx 仍用兜底，避免暴露堆栈。
    if (data?.message && (
      (error.response?.status === 503 && data.code === "RATE_LIMIT_STORE_UNAVAILABLE") ||
      (error.response?.status === 502 && data.code === "WECHAT_ANALYSIS_FAILED")
    )) {
      return { message: data.message, code: data.code };
    }
    if (error.response && error.response.status >= 500) {
      return error.response.status === 503
        ? {
            message: "后端服务未连接或启动异常，请检查后端服务和端口。",
            code: "BACKEND_UNAVAILABLE",
          }
        : {
            message: "后端接口返回异常，请查看后端日志。",
            code: "BACKEND_ERROR",
          };
    }

    // v1 唯一错误结构：{ code, message, details }
    if (data?.message) return { message: data.message, code: data.code, details: data.details };

    // 无响应体：后端不可达 / 超时 / 被 CORS 拒绝
    if (!error.response) {
      return { message: backendConnectionError() ?? error.message };
    }
    return { message: error.message };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

/** 统一错误文案：后端只返回 v1 统一结构 { code, message, details }。
 *  展示层只透出中文 message；code 是英文缩写，对终端用户无操作价值，
 *  仅打 console 便于排查，不上屏（曾以 `AUTH_REQUIRED: 用户名或密码错误` 直出登录页）。 */
export function errorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const { message, code } = normalizeError(error);
    if (code) console.debug(`[API] ${code}: ${message}`);
    return message;
  }
  return normalizeError(error).message;
}
