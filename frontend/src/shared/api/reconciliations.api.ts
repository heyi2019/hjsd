import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { AccountCheckResult, CalibrationPreview, Reconciliation } from "./types/finance";

export type CheckState = "matched" | "open" | "resolved" | "calibrated";

export type CheckAgeBucket = { age: number; count: number; amount: string };

export const reconciliationsApi = {
  internalCheck: () => api.get<AccountCheckResult>("/reconciliations/internal-check", { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  preview: (pool_id: number, reconciled_on: string) =>
    api.get<{ system_balance: string }>("/reconciliations/preview", { params: { pool_id, reconciled_on }, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  page: (params: { record_id?: number; limit: number; offset: number; age?: number; pending_as_of?: string; pool_id?: number; start?: string; end?: string; state?: CheckState }) =>
    api.get<{ items: Reconciliation[]; open_difference?: string; aging?: CheckAgeBucket[]; totals?: Record<CheckState, number>; total: number; limit: number; offset: number }>("/reconciliations/page", { params, refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  create: (data: Record<string, unknown>) => api.post<Reconciliation>("/reconciliations", data).then(r => r.data),
  calibrationPreview: (id: number) =>
    api.get<CalibrationPreview>(`/reconciliations/${id}/calibration-preview`, { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  calibrate: (id: number, data: CalibrationPreview) =>
    api.post<Reconciliation>(`/reconciliations/${id}/calibrate`, data).then(r => r.data),
  correct: (id: number, data: { statement_balance: string; expected_correction_id: number | null; reason: string }) =>
    api.post<Reconciliation>(`/reconciliations/${id}/corrections`, data).then(r => r.data),
  resolve: (id: number, reason: string, operator_user_ids?: number[], form_extra?: Record<string, unknown>) =>
    api.post<Reconciliation>(`/reconciliations/${id}/resolve`, { reason, operator_user_ids, form_extra }).then(r => r.data),
};
