import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import type { DataCenterSummary } from "../../../shared/api/types/reporting";
import { money } from "../../../shared/lib/format";
import { sumMoney } from "../../../shared/lib/money";
import { HelpHint, StatCard } from "../../../shared/ui";
import { ReportColumns } from "../charts/ReportColumns";

export function ProfitWaterfall({ summary, actions, loading }: { loading: boolean; actions: Record<string, (() => void) | undefined>; summary: DataCenterSummary | null }) {
  const order = summary?.account_sale_profit;
  const income = summary?.studio_other_income;
  const cost = summary?.studio_cost;
  const profit = summary?.operating_profit;
  const subtotal = Number(sumMoney([order, income]));
  const steps = [
    { label: "订单利润", value: order, start: 0, end: Number(order), color: "var(--desk-blue)" },
    { label: "工作室收入", value: income, start: Number(order), end: subtotal, color: "var(--desk-mint)" },
    { label: "工作室支出", value: cost, start: subtotal, end: Number(profit), color: "var(--desk-amber)" },
    { label: "经营利润", value: profit, start: 0, end: Number(profit), color: "var(--desk-blue)" },
  ];
  return <section className="visual-panel profit-waterfall" aria-label="经营利润构成">
    <h3><HelpHint label="经营利润构成" text="经营利润构成">经营利润 = 订单利润 − 工作室净收支。工作室净收支 = 工作室支出 − 工作室收入。</HelpHint></h3>
    <div className="report-series">单位（元）</div>
    <ChartRegion loading={loading} height={199}>
    {summary && <ReportColumns linked groups={steps.map(({ label, value, start, end, color }, i) => {
      const sign = (i === 1 || i === 2) && end !== start ? (end > start ? "+" : "−") : "";
      const amount = sign ? sign + money(value).replace(/^-/, "") : money(value);
      return {
        key: label, onClick: actions[label],
        bars: [{ start, end, color, description: label + " " + amount + " 元" }],
        caption: <StatCard label={label} value={amount} onClick={actions[label]} />,
      };
    })} />}
    </ChartRegion>
  </section>;
}
