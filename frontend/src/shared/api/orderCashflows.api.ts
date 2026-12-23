import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import { postWithConfirmation } from "./idempotency";
import type { Cashflow } from "./types/finance";

export type OrderCashflowDetail = {
  id: number;
  pool_id?: number;
  pool_name?: string;
  flow_no: string;
  kind: "MANUAL" | "REBATE" | "OTHER";
  amount_only?: boolean;
  editable_details?: boolean;
  category?: string;
  rebate_id: number | null;
  note: string;
  direction: string;
  amount: string;
  created_at: string;
  operator_user_ids: number[];
  operator: string;
};

export type OrderCashflowDetails = {
  items: OrderCashflowDetail[];
  summary: { count_in: number; count_out: number; total_in: string; total_out: string };
};

export type OrderCashflowSnapshot = Pick<OrderCashflowDetail, "amount" | "created_at" | "operator_user_ids" | "note" | "pool_id" | "direction">;
export type OrderCashflowDetailUpdate = Omit<OrderCashflowSnapshot, "note" | "pool_id" | "direction"> & { pool_id?: number; note?: string; expected: OrderCashflowSnapshot };

export const orderCashflowsApi = {
  create: (orderId: number, data: Record<string, unknown>, key: string) =>
    postWithConfirmation<Cashflow>(`/orders/${orderId}/cashflows`, data, key),
  listDetails: (orderId: number, scope: "all" | "manual") =>
    api.get<OrderCashflowDetails>(`/orders/${orderId}/cashflow-details`, {
      params: { scope, include_summary: true }, bypassCache: true,
    } as CacheAwareRequestConfig).then((r) => r.data),
  updateDetail: (orderId: number, flowId: number, data: OrderCashflowDetailUpdate) =>
    api.patch<OrderCashflowDetail>(`/orders/${orderId}/cashflow-details/${flowId}`, data).then((r) => r.data),
  removeDetail: (orderId: number, flowId: number, expected: OrderCashflowSnapshot) =>
    api.delete<void>(`/orders/${orderId}/cashflow-details/${flowId}`, { data: { expected } }).then((r) => r.data),
};
