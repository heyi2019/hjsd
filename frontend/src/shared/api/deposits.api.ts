import { idempotencyConfig } from "./idempotency";
import { api } from "./client";
import type { Cashflow, Deposit } from "./types/finance";
import type { ParticipantResolution } from "./types/customers";

export interface DepositCounterpartyInput {
  display_name: string;
  type: string;
  source: string;
  extra_values?: Record<string, unknown>;
  resolution?: Exclude<ParticipantResolution, { action: "UPDATE" }>;
}

export interface DepositCustomerInput {
  display_name: string;
  source: string;
  extra_values?: Record<string, unknown>;
  resolution?: Exclude<ParticipantResolution, { action: "UPDATE" }>;
}

type DepositWrite = Partial<Deposit> & {
  pool_id: number;
  amount: string;
  paid_on: string;
  counterparty_input?: DepositCounterpartyInput;
  customer_input?: DepositCustomerInput;
};

export const depositsApi = {
  linkCounterparty: (id: number, counterparty_id: number) => api.patch<Deposit>(`/deposits/${id}/counterparty`, { counterparty_id }).then((response) => response.data),
  page: (params: { limit: number; offset: number }) =>
    api.get<{ items: Deposit[]; total: number; limit: number; offset: number }>("/deposits/page", { params }).then((r) => r.data),
  create: (payload: DepositWrite, key: string) =>
    api.post<Deposit>("/deposits", payload, idempotencyConfig(key)).then((r) => r.data),
  update: (id: number, payload: DepositWrite, key?: string) =>
    api.put<Deposit>(`/deposits/${id}`, payload, key ? idempotencyConfig(key) : undefined).then((r) => r.data),
  release: (id: number, payload: { amount: string; released_on: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Deposit>(`/deposits/${id}/returns`, payload, idempotencyConfig(key)).then((r) => r.data),
  loss: (id: number, payload: { amount: string; lost_on: string; category: string; reason: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Cashflow>(`/deposits/${id}/losses`, payload, idempotencyConfig(key)).then((r) => r.data),
  /** 取消押金：仅未发生退还/损失的 PAID 押金；服务端全额写 DEPOSIT_CANCEL 冲正流水。 */
  cancel: (id: number, payload: { cancelled_on: string; reason: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) =>
    api.post<Deposit>(`/deposits/${id}/cancel`, payload).then((r) => r.data),
};
