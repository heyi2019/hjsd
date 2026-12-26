import { today } from "../lib/format";
import { isAxiosError } from "axios";
import { api, clearApiCache } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";
import type { Counterparty, Customer, CustomerDetail, CustomerSummary, DuplicateCandidate, Lead, LeadTodo, LeadFollowup, LeadSummary } from "./types/customers";

type CreatedDateFilter = { created_from?: string; created_to?: string };
type CustomerFilterParams = CreatedDateFilter & { keyword?: string; status?: string; created_by?: string[]; mine_orders?: boolean; trade_date_from?: string; trade_date_to?: string };
type CustomerListParams = CustomerFilterParams & { limit?: number; offset?: number; sort_desc?: boolean };
type MergeRevisions = { expected_source_revision: string; expected_target_revision: string };
export type CustomerOption = Pick<Customer, "id" | "customer_no" | "display_name"> & { contact_hint?: string | null; revision?: string };
export type CounterpartyOption = Pick<Counterparty, "id" | "counterparty_no" | "display_name"> & { contact_hint?: string | null; revision?: string };

const customerPage = (params?: CustomerListParams) =>
  api.get<PageResponse<Customer>>("/customers", {
    params: { limit: 10, offset: 0, ...params },
    paramsSerializer: { indexes: null },
  }).then((r) => r.data);

// 写入冲突意味着本地所见资料已过期。重新核对必须等服务端返回新数据。
function recheckConflict(error: unknown): never {
  if (isAxiosError(error) && error.response?.status === 409) clearApiCache();
  throw error;
}

export const customersApi = {
  get: (id: number) => api.get<Customer>(`/customers/${id}`, { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  options: (keyword = "", exact = false, includeContactHint = false) => {
    const config: CacheAwareRequestConfig = { params: { keyword, ...(exact ? { exact: true } : {}), ...(includeContactHint ? { include_contact_hint: true } : {}) }, ...(exact || includeContactHint ? { refreshCache: true } : {}) };
    return api.get<CustomerOption[]>("/customers/options", config).then((r) => r.data);
  },
  optionsByIds: (ids: number[]) => api.get<CustomerOption[]>("/customers/options/by-ids", { params: { ids }, paramsSerializer: { indexes: null }, refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  summary: (params: CustomerFilterParams & { today_date: string }) =>
    api.get<CustomerSummary>("/customers/summary", { params, paramsSerializer: { indexes: null } }).then((r) => r.data),
  /** 返回一个后端分页窗口，默认只请求当前列表页。 */
  page: (params?: CustomerListParams) => customerPage(params),
  create: (payload: Partial<Customer>, key: string) =>
    api.post<{ customer: Customer; duplicate_candidates: DuplicateCandidate[] }>(
      "/customers",
      payload, { headers: { "Idempotency-Key": key } },
    ).then((r) => r.data),
  detail: (id: number) => api.get<CustomerDetail>(`/customers/${id}/detail`).then((r) => r.data),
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

export const counterpartiesApi = {
  options: (type?: string, keyword = "", exact = false, includeContactHint = false) => {
    const config: CacheAwareRequestConfig = { params: { type, keyword, ...(exact ? { exact: true } : {}), ...(includeContactHint ? { include_contact_hint: true } : {}) }, ...(exact || includeContactHint ? { bypassCache: true } : {}) };
    return api.get<CounterpartyOption[]>("/counterparties/options", config).then((r) => r.data);
  },
  page: (params?: CreatedDateFilter & { type?: string; status?: string; created_by?: string[]; keyword?: string; limit?: number; offset?: number; sort_desc?: boolean }) =>
    api.get<PageResponse<Counterparty> & Partial<CustomerSummary>>("/counterparties/page", {
      params: { today_date: today(), limit: 10, offset: 0, ...params },
      paramsSerializer: { indexes: null },
    }).then((r) => r.data),
  create: (payload: Partial<Counterparty>, key: string) =>
    api.post<Counterparty>("/counterparties", payload, { headers: { "Idempotency-Key": key } }).then((r) => r.data),
  getByNumber: (number: string) => api.get<Counterparty>(`/counterparties/by-number/${encodeURIComponent(number)}`).then(r => r.data),
  get: (id: number, fresh = false) => api.get<Counterparty>(`/counterparties/${id}`, fresh ? { refreshCache: true } as CacheAwareRequestConfig : undefined).then((r) => r.data),
  patch: (id: number, payload: Partial<Counterparty> & { expected_revision?: string }) =>
    api.patch<Counterparty>(`/counterparties/${id}`, payload).then((r) => r.data),
  setStatus: (id: number, active: boolean, revision: string) =>
    api.patch<Counterparty>(`/counterparties/${id}/status`, { expected_revision: revision }, { params: { active } }).then((r) => r.data),
  merge: (id: number, targetId: number, reason: string, versions: MergeRevisions) =>
    api.post<Counterparty>(`/counterparties/${id}/merge`, { target_counterparty_id: targetId, reason, ...versions }).then((r) => r.data, recheckConflict),
};

type LeadOperation = { extra_values?: Record<string, unknown>; operator_user_ids?: number[]; expected_revision?: string };
type LeadConversion = LeadOperation & {
  order_no: string;
  customer_id?: number;
  confirmed_order_no?: string;
  confirmed_customer_id?: number;
};

export const leadsApi = {
  schedule: (id: number, date: string, revision?: string) =>
    api.post<Lead>(`/leads/${id}/schedule`, { next_followup_date: date, expected_revision: revision }).then(r => r.data),
  claim: (id: number, revision: string) => api.post<Lead>(`/leads/${id}/claim`, { expected_revision: revision }).then(r => r.data, recheckConflict),
  history: (id: number, customerId?: number) => api.get<LeadFollowup[]>(`/leads/${id}/followups`,
    customerId ? { params: { customer_id: customerId } } : undefined).then(r => r.data),
  followup: (id: number, data: { note: string; expected_revision?: string; next_followup_date?: string | null }, key: string) =>
    api.post<LeadFollowup>(`/leads/${id}/followups`, data, { headers: { "Idempotency-Key": key } }).then(r => r.data),
  getByNumber: (leadNo: string) => api.get<Lead>(`/leads/by-number/${encodeURIComponent(leadNo)}`).then(r => r.data),
  get: (id: number, customerId?: number) => api.get<Lead>(`/leads/${id}`,
    customerId ? { params: { customer_id: customerId }, refreshCache: true } as CacheAwareRequestConfig : undefined).then(r => r.data),
  page: (params?: CreatedDateFilter & { limit?: number; offset?: number; status?: string; keyword?: string; todo?: LeadTodo; customer_id?: number; sort_desc?: boolean }) =>
    api.get<PageResponse<Lead>>("/leads/page", {
      params: { limit: 10, offset: 0, ...params },
    }).then((r) => r.data),
  summary: (params?: CreatedDateFilter & { keyword?: string; todo?: LeadTodo }) => api.get<LeadSummary>("/leads/summary", { params }).then(r => r.data),
  create: (data: Record<string, unknown>, key: string) => api.post<Lead>("/leads", data, { headers: { "Idempotency-Key": key } }).then(r => r.data),
  update: (id: number, data: Record<string, unknown>) => api.patch<Lead>(`/leads/${id}`, data).then(r => r.data),
  close: (id: number, data: LeadOperation & { reason?: string }) => api.post<Lead>(`/leads/${id}/close`, data).then(r => r.data),
  orderOptions: (id: number, keyword = "") => api.get<string[]>(`/leads/${id}/order-options`, { params: { keyword } }).then(r => r.data),
  convert: (id: number, data: LeadConversion) => api.post<Lead>(`/leads/${id}/convert`, data).then(r => r.data),
};
