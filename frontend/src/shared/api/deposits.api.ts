import { idempotencyConfig, postWithConfirmation } from "./idempotency";
import type { CacheAwareRequestConfig } from "./getCache";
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
  expected_revision?: string;
  pool_id: number;
  amount: string;
  paid_on: string;
  counterparty_input?: DepositCounterpartyInput;
  customer_input?: DepositCustomerInput;
};

export type DepositAgeBucket = { age: number; count: number; held: string };
export type DepositTotals = { aging?: DepositAgeBucket[]; matched_held?: string | null; held: string; paid: string; returned: string; lost: string };

export const depositsApi = {
  linkCounterparty: (id: number, counterparty_id: number) => api.patch<Deposit>(`/deposits/${id}/counterparty`, { counterparty_id }).then((response) => response.data),
  page: (params: { record_id?: number; pool_id?: number; age?: number; outstanding_only?: boolean; by_amount?: boolean; by_due?: boolean; due?: string; limit: number; offset: number }) =>
    api.get<{ items: Deposit[]; totals?: DepositTotals; total: number; limit: number; offset: number }>("/deposits/page", { params, refreshCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  create: (payload: DepositWrite, key: string) =>
    postWithConfirmation<Deposit>("/deposits", payload, key),
  update: (id: number, payload: DepositWrite, key?: string) =>
    api.put<Deposit>(`/deposits/${id}`, payload, key ? idempotencyConfig(key) : undefined).then((r) => r.data),
  release: (id: number, payload: { expected_revision?: string; amount: string; released_on: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    postWithConfirmation<Deposit>(`/deposits/${id}/returns`, payload, key),
  loss: (id: number, payload: { expected_revision?: string; amount: string; lost_on: string; category: string; reason: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    postWithConfirmation<Cashflow>(`/deposits/${id}/losses`, payload, key),

};
