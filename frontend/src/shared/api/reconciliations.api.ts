import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { AccountCheckResult, Reconciliation } from "./types/finance";

export const reconciliationsApi = {
  internalCheck: () => api.get<AccountCheckResult>("/reconciliations/internal-check", { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  preview: (pool_id: number, reconciled_on: string) =>
    api.get<{ system_balance: string }>("/reconciliations/preview", { params: { pool_id, reconciled_on }, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  page: (params: { limit: number; offset: number }) =>
    api.get<{ items: Reconciliation[]; total: number; limit: number; offset: number }>("/reconciliations/page", { params }).then((r) => r.data),
  create: (data: Record<string, unknown>) => api.post<Reconciliation>("/reconciliations", data).then(r => r.data),
  correct: (id: number, data: { statement_balance: string; expected_correction_id: number | null; reason: string }) =>
    api.post<Reconciliation>(`/reconciliations/${id}/corrections`, data).then(r => r.data),
  resolve: (id: number, reason: string, operator_user_ids?: number[], form_extra?: Record<string, unknown>) =>
    api.post<Reconciliation>(`/reconciliations/${id}/resolve`, { reason, operator_user_ids, form_extra }).then(r => r.data),
};
