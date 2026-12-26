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
