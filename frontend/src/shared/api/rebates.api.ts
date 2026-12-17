import { api } from "./client";
import { postWithConfirmation } from "./idempotency";
import type { Rebate } from "./types/finance";

export const rebatesApi = {
  list: (params?: { source_order_id?: number }) =>
    api.get<Rebate[]>("/rebates", { params }).then((r) => r.data),
  create: (payload: Partial<Rebate> & {
    source_order_id: number;
    rebate_type: "BUY" | "SELL";
    amount: string;
    pool_id: number;
    collected_on: string;
    operator_user_ids?: number[];
    channel?: string;
    note?: string;
    form_extra?: Record<string, unknown>;
  }, key: string) =>
    postWithConfirmation<Rebate>("/rebates", payload, key),
  update: (id: number, payload: { expected_revision?: string; amount?: string; collected_on?: string; collected_at?: string; note?: string | null; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) =>
    api.patch<Rebate>(`/rebates/${id}`, payload).then((r) => r.data),
};
