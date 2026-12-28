import { Segmented } from "antd";
import dayjs from "dayjs";
import { useState } from "react";
import type { PayrollExpenseRow } from "@/shared/api/types/reporting";
import { money, today } from "@/shared/lib/format";
import { sumMoney } from "@/shared/lib/money";
import { HelpHint } from "@/shared/ui/HelpHint";
import { ChartLegend } from "@/shared/ui/charts/ChartLegend";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";
import type { ReportRange } from "../shared";

type Period = ReportRange["params"];
const DAILY_LIMIT = 93;

function shortPeriod(period: Period): period is Required<Period> {
  return Boolean(period.from && period.to && dayjs(period.to).diff(period.from, "day") < DAILY_LIMIT);
}

function paymentSeries(rows: PayrollExpenseRow[], monthly: boolean, period: Period) {
  // 明细已按利润核算日筛选，提前发放和跨期补发仍须落在实际发放日。
  const payments = new Map<string, string[]>();
  let latest = "";
  for (const row of rows) {
    const date = monthly ? row.paid_on.slice(0, 7) : row.paid_on;
    if (date > latest) latest = date;
    const amounts = payments.get(date) ?? [];
    amounts.push(row.net);
    payments.set(date, amounts);
  }
  const dates = new Set(payments.keys());
  // 短区间展示逐日金额。未到的日期、跨期发放与所选区间之间的空档不补零。
  if (!monthly && shortPeriod(period)) {
    const start = dayjs(period.from);
    const now = today();
    const end = dayjs(period.to < now ? period.to : now);
    const span = end.diff(start, "day");
    for (let i = 0; i <= span; i++) dates.add(start.add(i, "day").format("YYYY-MM-DD"));
  }
  const points = [...dates].sort().map(date => {
    const amount = sumMoney(payments.get(date) ?? []);
    return {
      date, display: money(amount), value: Number(amount),
      offset: monthly ? Number(date.slice(0, 4)) * 12 + Number(date.slice(5)) : Date.parse(date) / 86400000,
    };
  });
  return { points, latest };
}

export function PayrollTrendChart({ rows, period, employee }: {
  rows: PayrollExpenseRow[]; period: Period; employee: string;
}) {
  const [unit, setUnit] = useState<"day" | "month">(() => shortPeriod(period) ? "day" : "month");
  const monthly = unit === "month";
  const { points, latest } = paymentSeries(rows, monthly, period);
  return <section className="payroll-trend" aria-label="工资发放曲线">
    <div className="daily-trend__header">
      <h3><HelpHint label="工资发放曲线" text="工资发放曲线">
        按实际发放日或自然月汇总所选明细的实发工资。提前发放或补发的日期可能在所选账期之外。虚线表示中间有未展示的日期或月份。
      </HelpHint></h3>
      <Segmented aria-label="工资发放统计粒度" value={unit} onChange={setUnit}
        options={[{ label: "按日", value: "day" }, { label: "按月", value: "month" }]} />
    </div>
    <ChartLegend items={[{ label: "实发工资（元）", color: "var(--color-primary)" }]} />
    <ReportTrendChart key={unit + employee} monthly={monthly} label={monthly ? "实发工资月趋势" : "实发工资日趋势"}
      unit="元" points={points} selectedDate={latest} />
  </section>;
}
