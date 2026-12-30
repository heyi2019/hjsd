import type { CacheAwareRequestConfig } from "./getCache";
import { api } from "./client";
import { postWithConfirmation } from "./idempotency";
import type { Cashflow } from "./types/finance";

export type WithdrawalLimits = { available: string; unwithdrawn_profit: string; max_amount: string };

export const cashflowsApi = {
  withdrawalLimits: (poolId: number, cashflowId?: number, signal?: AbortSignal) =>
    api.get<WithdrawalLimits>("/cashflows/withdrawal-limits", {
      params: { pool_id: poolId, cashflow_id: cashflowId }, signal,
    }).then(r => r.data),
  create: (data: Record<string, unknown>, key: string) => postWithConfirmation<Cashflow>("/cashflows", data, key),
  update: (id: number, data: Record<string, unknown>) => api.put<Cashflow>(`/cashflows/${id}`, data).then(r => r.data),
  remove: (id: number, data: { expected_revision: string; expected: Pick<Cashflow, "pool_id" | "occurred_on" | "direction" | "amount"> }) =>
    api.delete<void>(`/cashflows/${id}`, { data }).then(() => undefined),
  list: (params?: {
    include_proof_issues?: boolean;
    include_proof_files?: boolean;
    flow_no?: string;
    pool_id?: number;
    order_id?: number;
    direction?: string;
    balance_flows?: boolean;
    exclude_transfers?: boolean;
    occurred_from?: string;
    occurred_to?: string;
    ledger_type?: string;
    proof_exception?: boolean;
    accounting_attribute?: string;
    category?: string;
    created_by?: string;
    keyword?: string;
    limit?: number;
    offset?: number;
    sort_desc?: boolean;
  }, signal?: AbortSignal) =>
    // 收支金额与笔数都由服务端按同一套筛选聚合，不受分页影响。
    api
      .get<{
        items: Cashflow[];
        total: number;
        total_in: string;
        total_out: string;
        count_in?: number;
        count_out?: number;
      }>("/cashflows", { params, signal, refreshCache: true } as CacheAwareRequestConfig)
      .then((r) => r.data),
  exportCsv: (params?: {
    pool_id?: number;
    order_id?: number;
    direction?: string;
    balance_flows?: boolean;
    exclude_transfers?: boolean;
    occurred_from?: string;
    occurred_to?: string;
    ledger_type?: string;
    proof_exception?: boolean;
    accounting_attribute?: string;
    category?: string;
    created_by?: string;
    keyword?: string;
    sort_desc?: boolean;
  }) =>
    api
      .get<Blob>("/cashflows/export.csv", {
        params: { ...params, _t: Date.now() },
        responseType: "blob",
      })
      .then((r) => r.data),
};
