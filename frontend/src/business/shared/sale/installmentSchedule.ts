import { compareMoney } from "../../../shared/lib/money";

export function downPaymentPeriods(down: unknown) {
  return compareMoney(String(down ?? "0"), "0") === 1 ? 1 : 0;
}

// 表单填总期数，预览与建约接口沿用余款期数。
export function repaymentPeriods(total: unknown, down: unknown) {
  return Number(total) - downPaymentPeriods(down);
}

export type InstallmentScheduleItem = { due_on?: unknown };

/** 唯一的期数→计划行同步规则；两种分期业务不可各自实现。 */
export function resizeInstallmentSchedule(
  current: InstallmentScheduleItem[] | undefined,
  periods: number,
  makeItem: (index: number) => InstallmentScheduleItem = () => ({}),
) {
  const existing = current ?? [];
  return periods > existing.length
    ? [...existing, ...Array.from({ length: periods - existing.length }, (_, index) => makeItem(existing.length + index))]
    : existing.slice(0, periods);
}

/** 合约 API 的计划载荷统一由此生成，确保期号和日期转换一致。 */
export function serializeInstallmentSchedule(
  items: InstallmentScheduleItem[] | undefined,
  toDateString: (value: unknown) => string,
) {
  return (items ?? []).map((item, index) => ({ period_no: index + 1, due_on: toDateString(item.due_on) }));
}
