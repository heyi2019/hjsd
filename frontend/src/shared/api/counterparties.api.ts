import { today } from "../lib/format";
import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";
import type { Counterparty, CustomerSummary } from "./types/customers";

import { type CreatedDateFilter, type MergeRevisions, recheckConflict } from "./partyRequests";

export type CounterpartyOption = Pick<Counterparty, "id" | "counterparty_no" | "display_name"> & { contact_hint?: string | null; revision?: string };

export const counterpartiesApi = {
  options: (type?: string, keyword = "", exact = false, includeContactHint = false) => {
    const config: CacheAwareRequestConfig = { params: { type, keyword, ...(exact ? { exact: true } : {}), ...(includeContactHint ? { include_contact_hint: true } : {}) }, ...(exact || includeContactHint ? { bypassCache: true } : {}) };
    return api.get<CounterpartyOption[]>("/counterparties/options", config).then((r) => r.data);
  },
  page: (params?: CreatedDateFilter & { type?: string; status?: string; created_by?: string[]; keyword?: string; limit?: number; offset?: number; sort_desc?: boolean }, options?: { signal?: AbortSignal }) =>
    api.get<PageResponse<Counterparty> & Partial<CustomerSummary>>("/counterparties/page", {
      params: { today_date: today(), limit: 10, offset: 0, ...params },
      paramsSerializer: { indexes: null },
      signal: options?.signal, awaitFresh: true,
    } as CacheAwareRequestConfig).then((r) => r.data),
  create: (payload: Partial<Counterparty>, key: string) =>
    api.post<Counterparty>("/counterparties", payload, { headers: { "Idempotency-Key": key } }).then((r) => r.data),
  getByNumber: (number: string, signal?: AbortSignal) => api.get<Counterparty>(`/counterparties/by-number/${encodeURIComponent(number)}`, { signal }).then(r => r.data),
  get: (id: number, fresh = false, signal?: AbortSignal) => api.get<Counterparty>(`/counterparties/${id}`, { signal, refreshCache: fresh } as CacheAwareRequestConfig).then((r) => r.data),
  patch: (id: number, payload: Partial<Counterparty> & { expected_revision?: string }) =>
    api.patch<Counterparty>(`/counterparties/${id}`, payload).then((r) => r.data),
  setStatus: (id: number, active: boolean, revision: string) =>
    api.patch<Counterparty>(`/counterparties/${id}/status`, { expected_revision: revision }, { params: { active } }).then((r) => r.data),
  merge: (id: number, targetId: number, reason: string, versions: MergeRevisions) =>
    api.post<Counterparty>(`/counterparties/${id}/merge`, { target_counterparty_id: targetId, reason, ...versions }).then((r) => r.data, recheckConflict),
};
