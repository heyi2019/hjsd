import { formExtraOrUndefined } from "@/shared/lib/formExtra";
import { compareMoney } from "@/shared/lib/money";
import { proofImagesPayload } from "@/shared/lib/proofImages";

export function hasRefund(amount: unknown) {
  return compareMoney(String(amount ?? ""), "0") === 1;
}

/** 上限只使用后端返回的可退余额或分期已收款，不从历史流水推算。 */
export function refundIssue(amount: string, limit: string, allowZero: boolean) {
  const sign = compareMoney(amount, "0");
  const comparison = compareMoney(amount, limit);
  if (sign === null || comparison === null || sign < 0 || (!allowZero && sign === 0)) return "invalid";
  return comparison > 0 ? "excess" : null;
}

function refundAccount(value: unknown) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("请选择可用的资金账户");
  return id;
}

/** 表单隐藏字段可能仍有旧值。无资金动作时不带账户和凭证。 */
export function refundFunds(amount: string, values: { pool_id?: number; proof_images?: string[] }) {
  if (!hasRefund(amount)) return {};
  return { pool_id: refundAccount(values.pool_id), ...proofImagesPayload(values) };
}

export function installmentCancellation(
  target: { revision?: string; paid_amount: string },
  values: Record<string, unknown>,
) {
  const amount = String(values.refund_amount ?? "").trim();
  if (!amount) throw new Error("请填写实际退款金额");
  const issue = refundIssue(amount, target.paid_amount, true);
  if (issue === "invalid") throw new Error("请输入非负金额，最多两位小数");
  if (issue === "excess") throw new Error("退款金额不能超过已收款金额");
  return {
    expected_revision: target.revision,
    cancelled_on: values.cancelled_on as string,
    reason: values.reason as string,
    refund_amount: amount,
    ...(hasRefund(amount) && {
      refund_pool_id: refundAccount(values.refund_pool_id),
      ...proofImagesPayload(values),
    }),
    operator_user_ids: values.operator_user_ids as number[] | undefined,
    form_extra: formExtraOrUndefined(values.form_extra),
  };
}
