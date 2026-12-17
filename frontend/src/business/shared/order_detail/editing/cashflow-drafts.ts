import type { OrderCashflowDetail } from "../../../../shared/api/orderCashflows.api";
import type { OrderExecutionEditPayload } from "../../../../shared/api/orders-api/orders";
import { hundredths } from "../../../../shared/lib/money";
import { editedMoneyError } from "./amount-validation";

export type CashflowChanges = {
  amount?: string;
  occurred_at?: string;
  operator_user_ids?: number[];
  note?: string;
};

export type ManualCashflowDraft = { original: OrderCashflowDetail; changes: CashflowChanges };

/** 手工流水和仅改金额的关联流水保存时保留首次编辑的原值。买卖和返点共用事件草稿，不在此重复提交。 */
export function buildManualCashflowEdits(
  drafts: Record<string, ManualCashflowDraft> = {},
): NonNullable<OrderExecutionEditPayload["cashflows"]> {
  return Object.values(drafts).flatMap(({ original, changes }) => {
    const { flow_no, pool_id, amount, created_at, operator_user_ids, note } = original;
    const patch: CashflowChanges = {};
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
    if (!original.amount_only && !(patch.note ?? note).trim()) throw new Error("请输入收支备注");
    return [{
      flow_no, expected: { amount, pool_id, occurred_at: created_at, operator_user_ids, note }, ...patch,
    }];
  });
}
