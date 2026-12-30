import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";
import type { Lead, LeadTodo, LeadFollowup, LeadSummary } from "./types/customers";

import { type CreatedDateFilter, recheckConflict } from "./partyRequests";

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
  history: (id: number, customerId?: number, signal?: AbortSignal) => api.get<LeadFollowup[]>(`/leads/${id}/followups`,
    { signal, params: customerId ? { customer_id: customerId } : undefined }).then(r => r.data),
  followup: (id: number, data: { note: string; expected_revision?: string; next_followup_date?: string | null }, key: string) =>
    api.post<LeadFollowup>(`/leads/${id}/followups`, data, { headers: { "Idempotency-Key": key } }).then(r => r.data),
  getByNumber: (leadNo: string, signal?: AbortSignal) => api.get<Lead>(`/leads/by-number/${encodeURIComponent(leadNo)}`, { signal }).then(r => r.data),
  get: (id: number, customerId?: number, signal?: AbortSignal) => api.get<Lead>(`/leads/${id}`,
    { signal, ...(customerId ? { params: { customer_id: customerId }, refreshCache: true } : {}) } as CacheAwareRequestConfig).then(r => r.data),
  page: (params?: CreatedDateFilter & { limit?: number; offset?: number; status?: string; keyword?: string; todo?: LeadTodo; customer_id?: number; sort_desc?: boolean }, options?: { signal?: AbortSignal }) =>
    api.get<PageResponse<Lead>>("/leads/page", {
      params: { limit: 10, offset: 0, ...params },
      refreshCache: params?.customer_id != null,
      signal: options?.signal, awaitFresh: true,
    } as CacheAwareRequestConfig).then((r) => r.data),
  summary: (params?: CreatedDateFilter & { keyword?: string; todo?: LeadTodo }, options?: { signal?: AbortSignal }) => api.get<LeadSummary>("/leads/summary", { params, signal: options?.signal, awaitFresh: true } as CacheAwareRequestConfig).then(r => r.data),
  create: (data: Record<string, unknown>, key: string) => api.post<Lead>("/leads", data, { headers: { "Idempotency-Key": key } }).then(r => r.data),
  update: (id: number, data: Record<string, unknown>) => api.patch<Lead>(`/leads/${id}`, data).then(r => r.data),
  close: (id: number, data: LeadOperation & { reason?: string }) => api.post<Lead>(`/leads/${id}/close`, data).then(r => r.data),
  orderOptions: (id: number, keyword = "") => api.get<string[]>(`/leads/${id}/order-options`, { params: { keyword } }).then(r => r.data),
  convert: (id: number, data: LeadConversion) => api.post<Lead>(`/leads/${id}/convert`, data).then(r => r.data),
};
