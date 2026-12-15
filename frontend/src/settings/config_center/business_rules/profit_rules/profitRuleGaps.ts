import dayjs from "dayjs";
import type { ProfitRule, ProfitRuleInput } from "@/shared/api/types/profitAllocation";

/** 按保存后的闭区间检查内部空档。首尾不延伸，重叠和倒置仍交给规则校验。 */
export function profitRuleGaps(rules: ProfitRule[], editing: number | "new", draft: ProfitRuleInput): string[] {
  const periods = [...rules.filter(rule => rule.id !== editing), draft]
    .sort((a, b) => (a.starts_on ?? "").localeCompare(b.starts_on ?? ""));
  const gaps: string[] = [];
  for (const [index, period] of periods.entries()) {
    const start = period.starts_on;
    if (start && period.ends_on && start > period.ends_on) return [];
    if (index === 0) continue;
    const previousEnd = periods[index - 1].ends_on;
    if (!previousEnd || !start || previousEnd >= start) return [];
    const first = dayjs(previousEnd).add(1, "day");
    const last = dayjs(start).subtract(1, "day");
    if (first.isAfter(last, "day")) continue;
    const format = "YYYY年M月D日";
    gaps.push(first.isSame(last, "day") ? first.format(format) : `${first.format(format)}至${last.format(format)}`);
  }
  return gaps;
}
