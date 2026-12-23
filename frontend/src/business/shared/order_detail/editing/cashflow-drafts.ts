import type { OrderCashflowDetail } from "../../../../shared/api/orderCashflows.api";
import type { OrderExecutionEditPayload } from "../../../../shared/api/orders-api/orders";
import { hundredths } from "../../../../shared/lib/money";
import { editedMoneyError } from "./amount-validation";

export type CashflowChanges = {
  pool_id?: number;
  amount?: string;
  occurred_at?: string;
  operator_user_ids?: number[];
  note?: string;
};

export type ManualCashflowDraft = { original: OrderCashflowDetail; changes: CashflowChanges };

/** 保留流水首次编辑的原值。买卖流水备注独立于业务事件备注。 */
export function buildManualCashflowEdits(
  drafts: Record<string, ManualCashflowDraft> = {},
): NonNullable<OrderExecutionEditPayload["cashflows"]> {
  return Object.values(drafts).flatMap(({ original, changes }) => {
    const { flow_no, pool_id, amount, created_at, operator_user_ids, note } = original;
    const patch: CashflowChanges = {};
    if (changes.pool_id !== undefined && changes.pool_id !== pool_id) patch.pool_id = changes.pool_id;
    if (changes.amount !== undefined) {
      const error = editedMoneyError(changes.amount, true);
      if (error) throw new Error(error);
      if (hundredths(changes.amount) !== hundredths(amount)) patch.amount = changes.amount;
    }
    if (changes.occurred_at !== undefined && changes.occurred_at !== created_at) {
      if (!changes.occurred_at) throw new Error("请选择创建时间");
      patch.occurred_at = changes.occurred_at;
    }
    if (changes.operator_user_ids && JSON.stringify(changes.operator_user_ids) !== JSON.stringify(operator_user_ids)) {
      patch.operator_user_ids = changes.operator_user_ids;
    }
    if (changes.note !== undefined && changes.note !== note) patch.note = changes.note.trim();
    if (!Object.keys(patch).length) return [];
    if (original.kind === "MANUAL" && !(patch.note ?? note).trim()) throw new Error("请输入收支备注");
    return [{
      flow_no, expected: { amount, pool_id, occurred_at: created_at, operator_user_ids, note }, ...patch,
    }];
  });
}
