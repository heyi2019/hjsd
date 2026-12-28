import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { FinanceOverview, Pool, PoolBalance, PoolBalanceTotals } from "./types/finance";
import { notifyReferenceDataChanged } from "../state/referenceDataEvents";

function poolChanged<T>(value: T): T {
  notifyReferenceDataChanged("pools");
  return value;
}

export type DailyBalance = { day: string; balance: string; accounts: {
  pool_id: number; balance: string; adjustment: string; calibrated: boolean;
}[] };

export const poolsApi = {
  balanceTrend: () => api.get<{ days: DailyBalance[] }>("/finance/overview/balance-trend",
    { refreshCache: true } as CacheAwareRequestConfig).then(response => response.data),
  occupiedOrders: (kind: "transit" | "installment") => api.get<{ items: { order_id: number; order_no: string; amount: string }[]; total_amount: string }>(
    "/finance/overview/occupied-orders", { params: { kind }, refreshCache: true } as CacheAwareRequestConfig,
  ).then(response => response.data),
  // 总览是只读 GET，沿用客户端的 Authorization 和团队头，无需等待浏览器读取 XSRF Cookie。
  overview: () => api.get<FinanceOverview>("/finance/overview", {
    refreshCache: true, withXSRFToken: false,
  } as CacheAwareRequestConfig).then((response) => response.data),
  update: (id: number, data: Partial<Pool> & { expected: { name: string; note: string | null; is_default: boolean } }) => api.patch<Pool>(`/pools/${id}`, data).then(r => poolChanged(r.data)),
  setStatus: (id: number, status: string) => api.patch<Pool>(`/pools/${id}/status`, {status}).then(r => poolChanged(r.data)),
  list: (options?: { fresh?: boolean; activeOnly?: boolean }) => {
    const config: CacheAwareRequestConfig = { refreshCache: true };
    if (options?.activeOnly) {
      return api.get<Pool[]>("/pools", { params: { include_disabled: false }, refreshCache: true } as CacheAwareRequestConfig)
        .then((r) => r.data);
    }
    const request = options?.fresh ? api.get<Pool[]>("/pools", config) : api.get<Pool[]>("/pools");
    return request.then((r) => r.data);
  },
  reorder: (ids: number[], expected_ids: number[]) => api.put<Pool[]>("/pools/order", { ids, expected_ids }).then((r) => poolChanged(r.data)),
  create: (payload: Partial<Pool>) => api.post<Pool>("/pools", payload).then((r) => poolChanged(r.data)),
  remove: (id: number) => api.delete<void>(`/pools/${id}`).then(r => poolChanged(r.data)),
  /** 全部可见池的余额 + 服务端汇总；替代逐池 N+1 与前端累加。 */
  balances: () =>
    api
      .get<{ items: PoolBalance[]; totals: PoolBalanceTotals }>("/pools/balances", { refreshCache: true } as CacheAwareRequestConfig)
      .then((r) => r.data),
};
