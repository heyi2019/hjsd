import { ordersApi } from "../../../shared/api/orders-api/orders";

export type SystemOffsaleInput = {
  reason: string;
  unlisted_at: string;
  operator_user_ids?: number[];
  form_extra?: Record<string, unknown>;
  idempotencyKey: string;
};

export function postSystemOffsale(orderId: number, input: SystemOffsaleInput) {
  return ordersApi.inventoryOffsale(orderId, {
    reason: input.reason,
    operator_user_ids: input.operator_user_ids,
    occurred_on: input.unlisted_at.slice(0, 10),
    unlisted_at: input.unlisted_at,
    form_extra: input.form_extra,
  }, input.idempotencyKey);
}
