import { api, type CacheAwareRequestConfig } from "./client";
import type { ProfitAllocationList, ProfitRule, ProfitRuleInput, RemainderRecipient } from "./types/profitAllocation";

/** 订单利润分润配置接口：只保存利润归属配置，不创建资金流水。 */
export const profitAllocationApi = {
  rules: () => api.get<ProfitRule[]>("/profit-allocation/rules").then((r) => r.data),
  createRule: (payload: ProfitRuleInput) => api.post<ProfitRule>("/profit-allocation/rules", payload).then((r) => r.data),
  updateRule: (id: number, payload: ProfitRuleInput) => api.put<ProfitRule>(`/profit-allocation/rules/${id}`, payload).then((r) => r.data),
  allocations: (orderId: number) =>
    api.get<ProfitAllocationList>(`/orders/${orderId}/profit-allocations`, { refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  set: (orderId: number, items: { employee_ids?: number[]; user_id?: number | null; role: string; allocation_type?: "BUY" | "SELL" | "OPERATION" | "COMPANY" | "" | null; allocation_rate?: string | null; allocation_amount?: string | null }[], formExtra: Record<string, unknown> | undefined, amountsChanged: boolean, expectedOrderProfit: string, ratesChanged: boolean, remainderRecipient?: RemainderRecipient) =>
    api.put<ProfitAllocationList>(`/orders/${orderId}/profit-allocations`, { items, form_extra: formExtra, amounts_changed: amountsChanged, rates_changed: ratesChanged, expected_order_profit: expectedOrderProfit, ...(remainderRecipient ? { remainder_recipient: remainderRecipient } : {}) }).then((r) => r.data),
};
