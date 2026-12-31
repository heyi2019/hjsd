import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { ProfitAllocationList, ProfitRule, ProfitRuleInput, RemainderRecipient } from "./types/profitAllocation";
import { notifyReferenceDataChanged } from "../state/referenceDataEvents";

/** 订单利润分润配置接口：只保存利润归属配置，不创建资金流水。 */
export const profitAllocationApi = {
  rules: () => api.get<ProfitRule[]>("/profit-allocation/rules", { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  startDate: () => api.get<{ start_date: string | null }>("/profit-allocation/start-date", { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  updateStartDate: (startDate: string | null, expectedStartDate: string | null) => api.put<{ start_date: string | null }>("/profit-allocation/start-date", { start_date: startDate, expected_start_date: expectedStartDate }).then((r) => { notifyReferenceDataChanged("optionSets"); return r.data; }),
  createRule: (payload: ProfitRuleInput) => api.post<ProfitRule>("/profit-allocation/rules", payload).then((r) => r.data),
  updateRule: (id: number, payload: ProfitRuleInput, expected: ProfitRuleInput) => api.put<ProfitRule>(`/profit-allocation/rules/${id}`, { ...payload, expected }).then((r) => r.data),
  allocations: (orderId: number) =>
    api.get<ProfitAllocationList>(`/orders/${orderId}/profit-allocations`, { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  cancel: (orderId: number, revision: string) =>
    api.put<ProfitAllocationList>(`/orders/${orderId}/profit-allocations`, { cancel: true, expected_revision: revision }).then(r => r.data),
  set: (orderId: number, items: { employee_ids?: number[]; role: string; allocation_type?: "BUY" | "SELL" | "OPERATION" | "COMPANY" | ""; allocation_rate?: string | null; allocation_amount?: string | null }[], formExtra: Record<string, unknown> | undefined, amountsChanged: boolean, expectedOrderProfit: string, ratesChanged: boolean, remainderRecipient?: RemainderRecipient, expectedRevision?: string) =>
    api.put<ProfitAllocationList>(`/orders/${orderId}/profit-allocations`, { items, form_extra: formExtra, amounts_changed: amountsChanged, rates_changed: ratesChanged, expected_order_profit: expectedOrderProfit, expected_revision: expectedRevision, ...(remainderRecipient ? { remainder_recipient: remainderRecipient } : {}) }).then((r) => r.data),
};
