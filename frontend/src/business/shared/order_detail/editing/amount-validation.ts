import { moneyValidationError } from "../../../../shared/lib/validators";
import { hundredths } from "../../../../shared/lib/money";

/** 订单详情金额与后端 DECIMAL(18,2) 输入限制保持一致。 */
export function editedMoneyError(value: string, positive = false): string | undefined {
  if (!value) return "请输入金额";
  if (positive && hundredths(value) === 0n) return "金额必须大于 0";
  return moneyValidationError(value, "金额", { maxIntegerDigits: 16 });
}
