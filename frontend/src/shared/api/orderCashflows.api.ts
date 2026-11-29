import { api } from "./client";
import { idempotencyConfig } from "./idempotency";
import type { Cashflow } from "./types/finance";

export type OrderCashflowDetail = {
  id: number;
  pool_id?: number;
  flow_no: string;
  kind: "MANUAL" | "REBATE" | "OTHER";
  category?: string;
  rebate_id: number | null;
  note: string;
  direction: string;
  amount: string;
  created_at: string;
  operator_user_ids: number[];
  operator: string;
};

export type OrderCashflowSnapshot = Pick<OrderCashflowDetail, "amount" | "created_at" | "operator_user_ids" | "note" | "pool_id" | "direction">;
export type OrderCashflowDetailUpdate = Omit<OrderCashflowSnapshot, "note" | "pool_id" | "direction"> & { note?: string; expected: OrderCashflowSnapshot };

export const orderCashflowsApi = {
  create: (orderId: number, data: Record<string, unknown>, key?: string) =>
    api.post<Cashflow>(`/orders/${orderId}/cashflows`, data, idempotencyConfig(key)).then((r) => r.data),
  listDetails: (orderId: number, scope: "all" | "manual") =>
    api.get<OrderCashflowDetail[]>(`/orders/${orderId}/cashflow-details`, { params: { scope } }).then((r) => r.data),
  updateDetail: (orderId: number, flowId: number, data: OrderCashflowDetailUpdate) =>
    api.patch<OrderCashflowDetail>(`/orders/${orderId}/cashflow-details/${flowId}`, data).then((r) => r.data),
  removeDetail: (orderId: number, flowId: number, expected: OrderCashflowSnapshot) =>
    api.delete<void>(`/orders/${orderId}/cashflow-details/${flowId}`, { data: { expected } }).then((r) => r.data),
};
