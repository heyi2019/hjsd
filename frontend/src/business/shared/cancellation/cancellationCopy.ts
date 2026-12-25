/** 分期售出取消后，回收和提号账号均回到库存。 */
import { money } from "@/shared/lib/format";
import { compareMoney } from "@/shared/lib/money";

/** 取消成功的提示：含退款金额与账号归宿。 */
export function cancelRefundSuccess(
  refundAmount: string | number | null | undefined,
  accountStatus?: string | null,
): string {
  const summary = refundAmount != null && compareMoney(String(refundAmount), "0") === 0
    ? "分期已取消，本次无退款流水"
    : `退款已登记：¥${money(refundAmount)}`;
  return accountStatus === "WAITING" ? `${summary}，账号已回到库存` : summary;
}

/** 退款确认弹窗的说明文案。 */
export function cancelRefundIntro(mobile = false): string {
  return `填写${mobile ? "退款金额" : "实际退款金额"}，有退款时请选择退款账户；有关联账号时，取消后账号回到库存。`;
}

export function installmentCancelLabel(amount: unknown): string {
  const value = String(amount ?? "");
  return compareMoney(value, "0") === 1 ? `确认退款 ¥${money(value)} 并终止分期` : "确认终止分期";
}
