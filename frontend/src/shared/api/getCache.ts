import { clearSessionCounts } from "./sessionCounts";
import { requestTeamId } from "./teamSelection";
import axios, { type AxiosAdapter, type AxiosInstance, type AxiosRequestConfig, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { markReadExhausted, readRetryDelay, readRetryTimeout } from "../reload/recoveryPolicy";
import { startConnectionTrace } from "./connectionDiagnostics";

export type CacheAwareRequestConfig = AxiosRequestConfig & {
  /** 核单操作由调用方在确认结束后上报最终结果。 */
  traceAfterConfirmation?: boolean;
  /** POST 只读核对或校验，服务端不提交业务写入。 */
  readOnlyPost?: true;
  refreshCache?: boolean;
  /** 已由页面保留上次结果，过期时把最新响应交还调用方。 */
  awaitFresh?: boolean;
  /** 导航预读可提前等待即将过期的响应更新，不延长原有有效期。 */
  minFreshMs?: number;
  /** 接口要求有响应正文时，避免重试再次命中空响应。 */
  skipEmptyCache?: boolean;
  /** 用于每次都必须到达后端的 GET，例如需要逐次记录审计的导出。 */
  bypassCache?: boolean;
};

export const GET_CACHE_TTL_MS = 3_000;
const MAX_ENTRY_SIZE = 2 * 1024 * 1024;
const MAX_CACHE_SIZE = 16 * 1024 * 1024;

// Estimate retained JSON without serializing a second copy. Stop at the entry budget.
function estimateResponseSize(value: unknown): number {
  let size = 0;
  function add(item: unknown, depth: number) {
    if (depth > 64) {
      size = MAX_ENTRY_SIZE + 1;
      return;
    }
    size += 16;
    if (typeof item === "string") size += item.length * 2;
    else if (Array.isArray(item)) {
      for (const child of item) {
        if (size > MAX_ENTRY_SIZE) break;
        add(child, depth + 1);
      }
    } else if (item && typeof item === "object") {
      for (const key in item) {
        if (size > MAX_ENTRY_SIZE) break;
        if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
        size += key.length * 2 + 8;
        add((item as Record<string, unknown>)[key], depth + 1);
      }
    }
  }
  add(value, 0);
  return size;
}

export function installGetCache(api: AxiosInstance, baseURL: string, accessTokenKey: string, getDevUser: () => string) {
  // ---- GET 轻量缓存：并发去重 + 陈旧重验（真 SWR） ----
  // 背景：性能压测发现页面/弹窗「换页慢」主要源于 useReloadOnActive 每次切页全量重拉、
  // 列表不分页全量拉取，以及多组件挂载并发打同一接口。本层在共享客户端统一收敛：
  //  1) 并发相同 GET 只发一次请求，其余复用（去重）；
  //  2) 命中缓存立即返回（即便已超 TTL，只要在 MAX_STALE 窗口内也先返回陈旧值），
  //     并后台静默重验更新（stale-while-revalidate）——切走再切回 tab 不再阻塞于网络往返；
  //  3) 任何写操作（POST/PUT/PATCH/DELETE）成功后清空全部 GET 缓存，
  //     保证建单/取消后再次读取立即可见最新数据。
  // 设计边界：TTL 仅 3s（决定后台重验频率）；MAX_STALE 30s（决定「多陈旧的缓存仍敢先返回」）；
  // 仅缓存成功响应（不缓存 5xx/网络错误）。安全网：写操作清空缓存，停留期间若有写则下次必走网络。
  // 陈旧容忍窗口：超过 TTL 但在该窗口内仍先返回缓存值并后台重验，避免「切走稍久再切回」也卡网络。
  const GET_CACHE_MAX_STALE_MS = 30_000;
  const GET_CACHE_MAX_ENTRIES = 256;

  interface CacheEntry {
    data: unknown;
    status: number;
    headers: AxiosResponse["headers"];
    expireAt: number;
  }

  const responseCache = new Map<string, CacheEntry & { size: number }>();
  let retainedSize = 0;
  type PendingRead = {
    request: Promise<CacheEntry>;
    refresh: boolean;
    controller: AbortController;
    readers: number;
    background: boolean;
  };
  const pending = new Map<string, PendingRead>();
  let earliestExpiry = Infinity;
  let cacheGeneration = 0;

  function forgetResponse(key: string) {
    const entry = responseCache.get(key);
    if (!entry) return;
    responseCache.delete(key);
    retainedSize -= entry.size;
  }

  function cacheResponse(key: string, entry: CacheEntry): void {
    forgetResponse(key);
    const size = estimateResponseSize(entry.data) + key.length * 2;
    if (size > MAX_ENTRY_SIZE) return;
    const cutoff = Date.now() - GET_CACHE_MAX_STALE_MS;
    // 淘汰或覆盖只会让下界偏早，最多多清扫一次，不会延长可读取期限。
    if (earliestExpiry <= cutoff) {
      earliestExpiry = Infinity;
      for (const [cachedKey, cached] of responseCache) {
        if (cached.expireAt <= cutoff) forgetResponse(cachedKey);
        else earliestExpiry = Math.min(earliestExpiry, cached.expireAt);
      }
    }
    earliestExpiry = Math.min(earliestExpiry, entry.expireAt);
    responseCache.set(key, { ...entry, size });
    retainedSize += size;
    while (responseCache.size > GET_CACHE_MAX_ENTRIES || retainedSize > MAX_CACHE_SIZE) {
      const oldest = responseCache.keys().next().value;
      if (oldest === undefined) break;
      forgetResponse(oldest);
    }
  }

  // 纯传输层：复用相同 baseURL 与默认 xhr adapter，但不挂载本项目拦截器，
  // 供缓存层直接发起真实网络请求（避免与缓存拦截器相互递归）。
  const transport = axios.create({ baseURL, timeout: 15_000 });

  function currentIdentity(): string {
    const token = import.meta.env.DEV ? null : localStorage.getItem(accessTokenKey);
    return JSON.stringify([token ? `Bearer ${token}` : getDevUser(), requestTeamId()]);
  }

  function buildCacheKey(config: Pick<AxiosRequestConfig, "method" | "url" | "params" | "headers">): string {
    // 请求拦截器按后注册先执行：此处可能还没注入认证头，直接使用实际会话身份区分缓存。
    const auth = currentIdentity();
    const params = config.params ? JSON.stringify(config.params) : "";
    return `${String(config.method || "get").toUpperCase()} ${auth} ${config.url ?? ""} ${params}`;
  }

  // 网络切换或服务重启可能短暂断开连接。重试放在并发去重内部，避免每个调用方各发一轮。
  async function sendReadWithRetry<T>(config: InternalAxiosRequestConfig, send: (timeout?: number) => Promise<T>): Promise<T> {
    const trace = startConnectionTrace(config);
    const generation = cacheGeneration;
    const identity = currentIdentity();
    let firstFailure: unknown;
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await send(attempt ? Math.min(config.timeout || readRetryTimeout, readRetryTimeout) : config.timeout);
        if (attempt) trace?.(firstFailure, attempt, true);
        return result;
      } catch (error) {
        if (!axios.isAxiosError(error) || axios.isCancel(error)) throw error;
        firstFailure ??= error;
        const delay = readRetryDelay(error, attempt);
        if (delay === undefined) {
          if (attempt > 0) markReadExhausted(error);
          trace?.(firstFailure, attempt, false);
          throw error;
        }
        const signal = config.signal;
        if (signal?.aborted) throw new axios.CanceledError("读取已取消");
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal?.removeEventListener?.("abort", done);
            resolve();
          };
          const timer = setTimeout(done, delay);
          signal?.addEventListener?.("abort", done);
        });
        if (signal?.aborted) throw new axios.CanceledError("读取已取消");
        if (generation !== cacheGeneration || identity !== currentIdentity()) throw error;
      }
    }
  }

  async function realSend(config: InternalAxiosRequestConfig): Promise<CacheEntry> {
    // transport 复用 baseURL + xhr adapter 但**不挂载本项目拦截器**，
    // 因此 GET 请求在缓存拦截器（注册在后、先执行）抢先发出时，
    // api 的鉴权拦截器（注册在前、后执行）尚未注入 X-Dev-User，
    // 导致 header 缺失 → 后端 401「未登录或凭证已失效」。
    // 在此显式补 dev 鉴权头，与 api 的鉴权拦截器保持同源口径。
    const headers = new axios.AxiosHeaders(config.headers);
    const token = import.meta.env.DEV ? null : localStorage.getItem(accessTokenKey);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    else headers.set("X-Dev-User", getDevUser());
    const teamId = requestTeamId();
    if (teamId) headers.set("X-Team-Id", String(teamId));
    const cfg: AxiosRequestConfig = {
      ...config,
      headers,
      // realSend 是缓存层的真实网络出口，不能继承 api 请求上的去重/SWR 临时 adapter，
      // 否则后台重验会再次进入自身，形成递归。
      adapter: undefined,
      transformRequest: config.transformRequest,
      transformResponse: config.transformResponse,
    };
    const resp = await sendReadWithRetry(config, (timeout) => transport.request({ ...cfg, timeout }));
    return { data: resp.data, status: resp.status, headers: resp.headers, expireAt: Date.now() + GET_CACHE_TTL_MS };
  }

  function fakeResponse(entry: CacheEntry): AxiosResponse {
    return {
      data: entry.data,
      status: entry.status,
      statusText: "OK",
      headers: entry.headers,
      config: { headers: new axios.AxiosHeaders() } as InternalAxiosRequestConfig,
      request: {},
    };
  }

  function useRead(key: string, entry: PendingRead, signal: InternalAxiosRequestConfig["signal"]): AxiosAdapter {
    entry.readers += 1;
    const response = new Promise<AxiosResponse>((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return false;
        done = true;
        signal?.removeEventListener?.("abort", cancel);
        entry.readers -= 1;
        return true;
      };
      const cancel = () => {
        if (!finish()) return;
        if (!entry.readers && !entry.background) {
          if (pending.get(key) === entry) pending.delete(key);
          entry.controller.abort();
        }
        reject(new axios.CanceledError("读取已取消"));
      };
      entry.request.then(
        value => { if (finish()) resolve(fakeResponse(value)); },
        error => { if (finish()) reject(error); },
      );
      if (signal?.aborted) cancel();
      else signal?.addEventListener?.("abort", cancel);
    });
    // Axios 可能在进入 adapter 前发现取消。
    void response.catch(() => undefined);
    return () => response;
  }

  function startCachedRequest(key: string, config: InternalAxiosRequestConfig, background = false): PendingRead {
    const generation = cacheGeneration;
    const controller = new AbortController();
    const request = realSend({ ...config, signal: controller.signal })
      .then((entry) => {
        if ((config as CacheAwareRequestConfig).skipEmptyCache && (entry.data == null || entry.data === "")) return entry;
        if (generation === cacheGeneration && pending.get(key)?.request === request) cacheResponse(key, entry);
        return entry;
      })
      .finally(() => {
        if (pending.get(key)?.request === request) pending.delete(key);
      });
    const entry = { request, refresh: Boolean((config as CacheAwareRequestConfig).refreshCache), controller, readers: 0, background };
    pending.set(key, entry);
    return entry;
  }

  api.interceptors.request.use((config: InternalAxiosRequestConfig) => {
    const method = String(config.method || "get").toUpperCase();
    // 这两个首屏检查绕过缓存。其他绕过缓存的请求可能涉及导出审计，不自动重发。
    if (method === "GET" && (config.url === "/health" || config.url === "/auth/me")
      && (config as CacheAwareRequestConfig).bypassCache) {
      const adapter = axios.getAdapter(config.adapter ?? api.defaults.adapter);
      config.adapter = (request) => sendReadWithRetry(request, (timeout) => adapter({ ...request, timeout }));
      return config;
    }
    if (method !== "GET" || config.responseType === "blob" || config.responseType === "arraybuffer"
      || (config as InternalAxiosRequestConfig & CacheAwareRequestConfig).bypassCache) {
      if ((config as CacheAwareRequestConfig).traceAfterConfirmation) return config;
      const trace = startConnectionTrace(config);
      if (trace) {
        const adapter = axios.getAdapter(config.adapter ?? api.defaults.adapter);
        config.adapter = async (request) => {
          try {
            return await adapter(request);
          } catch (error) {
            trace(error, 0, false);
            throw error;
          }
        };
      }
      return config;
    }
    const key = buildCacheKey(config);
    if ((config as InternalAxiosRequestConfig & CacheAwareRequestConfig).refreshCache) {
      // 强刷替换普通读取，后续强刷和普通读取共用同一个在途请求。
      const current = pending.get(key);
      forgetResponse(key);
      const entry = current?.refresh ? current : startCachedRequest(key, config);
      config.adapter = useRead(key, entry, config.signal);
      return config;
    }
    const now = Date.now();
    const cached = responseCache.get(key);
    if (cached && cached.expireAt > now - GET_CACHE_MAX_STALE_MS) {
      responseCache.delete(key);
      responseCache.set(key, cached);
    } else if (cached) {
      forgetResponse(key);
    }
    const minFreshMs = Math.max(0, (config as CacheAwareRequestConfig).minFreshMs ?? 0);
    if (cached && cached.expireAt > now + minFreshMs) {
      config.adapter = async () => fakeResponse(cached);
      return config;
    }
    if (cached && !(config as CacheAwareRequestConfig).awaitFresh && cached.expireAt > now - GET_CACHE_MAX_STALE_MS) {
      if (!pending.has(key)) void startCachedRequest(key, config, true).request.catch(() => undefined);
      config.adapter = async () => fakeResponse(cached);
      return config;
    }
    const entry = pending.get(key) ?? startCachedRequest(key, config);
    config.adapter = useRead(key, entry, config.signal);
    return config;
  });

  /** 清空全部 GET 缓存，并丢弃失效前尚未完成的结果。 */
  function clearApiCache(): void {
    clearSessionCounts();
    cacheGeneration += 1;
    responseCache.clear();
    retainedSize = 0;
    pending.clear();
    earliestExpiry = Infinity;
  }

  /** 批量预取只填空缺，不能覆盖实际打开时的请求或跨过一次写入、账号或团队切换。 */
  function capturePrefetch() {
    const generation = cacheGeneration;
    const identity = currentIdentity();
    return (url: string, params: Record<string, string | boolean>, data: unknown) => {
      if (generation !== cacheGeneration || identity !== currentIdentity()) return;
      const key = buildCacheKey({ url, params });
      if (pending.has(key) || responseCache.has(key)) return;
      cacheResponse(key, { data, status: 200, headers: {}, expireAt: Date.now() + GET_CACHE_TTL_MS });
    };
  }

  // 仅用于等待强刷时的只读预览。复用同一身份、团队、写入失效和过期边界。
  function peekFreshGet(url: string, params?: Record<string, boolean | string | number | undefined>, minRemainingMs: number | "swr-preview" = 0): unknown {
    const entry = responseCache.get(buildCacheKey({ url, params }));
    const remaining = minRemainingMs === "swr-preview" ? -GET_CACHE_MAX_STALE_MS : Math.max(0, minRemainingMs);
    return entry && entry.expireAt > Date.now() + remaining ? entry.data : undefined;
  }

  function captureReadScope() {
    const generation = cacheGeneration;
    const identity = currentIdentity();
    return () => generation === cacheGeneration && identity === currentIdentity();
  }

  return { clearApiCache, capturePrefetch, peekFreshGet, captureReadScope };
}
