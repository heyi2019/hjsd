import { api, peekFreshGet } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";
import type { Customer, CustomerDetail, CustomerSummary, DuplicateCandidate } from "./types/customers";

import { type CreatedDateFilter, type MergeRevisions, recheckConflict } from "./partyRequests";

type CustomerFilterParams = CreatedDateFilter & { keyword?: string; status?: string; created_by?: string[]; mine_orders?: boolean; trade_date_from?: string; trade_date_to?: string };
type CustomerListParams = CustomerFilterParams & { limit?: number; offset?: number; sort_desc?: boolean };
export type CustomerOption = Pick<Customer, "id" | "customer_no" | "display_name"> & { contact_hint?: string | null; revision?: string };

// 只复用当前会话、尚未过期的无筛选列表，参数顺序与实际 GET 一致。
export function freshCustomerPage(limit: number, offset: number, descending: boolean) {
  const page = peekFreshGet("/customers", {
    limit, offset, ...(descending ? {} : { sort_desc: false }),
  }) as PageResponse<Customer> | undefined;
  if (!page || !Array.isArray(page.items) || !Number.isSafeInteger(page.total)
    || page.limit !== limit || page.offset !== offset || !page.items.length
    || page.items.length !== Math.min(limit, page.total - offset)) return;
  return page;
}

const customerPage = (params?: CustomerListParams, options?: { minFreshMs?: number; signal?: AbortSignal }) =>
  api.get<PageResponse<Customer>>("/customers", {
    params: { limit: 10, offset: 0, ...params },
    paramsSerializer: { indexes: null }, awaitFresh: true, minFreshMs: options?.minFreshMs, signal: options?.signal,
  } as CacheAwareRequestConfig).then((r) => r.data);

export const customersApi = {
  get: (id: number) => api.get<Customer>(`/customers/${id}`, { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  options: (keyword = "", exact = false, includeContactHint = false) => {
    const config: CacheAwareRequestConfig = { params: { keyword, ...(exact ? { exact: true } : {}), ...(includeContactHint ? { include_contact_hint: true } : {}) }, ...(exact || includeContactHint ? { refreshCache: true } : {}) };
    return api.get<CustomerOption[]>("/customers/options", config).then((r) => r.data);
  },
  optionsByIds: (ids: number[]) => api.get<CustomerOption[]>("/customers/options/by-ids", { params: { ids }, paramsSerializer: { indexes: null }, refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  summary: (params: CustomerFilterParams & { today_date: string }, options?: { signal?: AbortSignal }) =>
    api.get<CustomerSummary>("/customers/summary", { params, signal: options?.signal, paramsSerializer: { indexes: null }, awaitFresh: true } as CacheAwareRequestConfig).then((r) => r.data),
  /** 返回一个后端分页窗口，默认只请求当前列表页。 */
  page: customerPage,
  create: (payload: Partial<Customer>, key: string) =>
    api.post<{ customer: Customer; duplicate_candidates: DuplicateCandidate[] }>(
      "/customers",
      payload, { headers: { "Idempotency-Key": key } },
    ).then((r) => r.data),
  detail: (id: number, signal?: AbortSignal) => api.get<CustomerDetail>(`/customers/${id}/detail`, { signal }).then((r) => r.data),
  patch: (id: number, payload: Partial<Customer> & { expected_revision?: string }) =>
    api.patch<Customer>(`/customers/${id}`, payload).then((r) => r.data),
  setStatus: (id: number, status: string, revision: string) =>
    api.patch<Customer>(`/customers/${id}/status`, { status, expected_revision: revision }).then((r) => r.data),
  merge: (id: number, target_customer_id: number, reason: string, versions: MergeRevisions) =>
    api.post<Customer>(`/customers/${id}/merge`, { target_customer_id, reason, ...versions }).then((r) => r.data, recheckConflict),
  exportCsv: (params?: CustomerFilterParams & { sort_desc?: boolean }) =>
    api
      .get<Blob>("/customers/export.csv", {
        params: { ...params, _t: Date.now() },
        paramsSerializer: { indexes: null },
        responseType: "blob",
      })
      .then((r) => r.data),
};
