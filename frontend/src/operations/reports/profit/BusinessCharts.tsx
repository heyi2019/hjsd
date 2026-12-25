import type { BusinessPnlReport } from "../../../shared/api/types/reporting";
import { money } from "../../../shared/lib/format";
import { ORDER_TYPE_LABEL } from "../../../shared/lib/labels";
import { MetricRing } from "../../../shared/ui/MetricCharts";
import { ReportColumns } from "../charts/ReportColumns";

export function BusinessCharts({ report }: { report: BusinessPnlReport }) {
  if (!report.items.length) return null;
  const rows = report.items.map(row => ({ ...row, label: ORDER_TYPE_LABEL[row.order_type] ?? row.order_type }));
  const series = [
    { key: "main_income", label: "订单收入", color: "var(--desk-blue)" },
    { key: "cost", label: "成本", color: "var(--desk-mint)" },
  ] as const;
  return <div className="desktop-visuals">
    {report.total.order_count != null && rows.every(row => row.order_count != null) &&
      <MetricRing title="订单分布" caption="已核算订单" total={report.total.order_count}
        items={rows.map(row => ({ label: row.label, value: row.order_count! }))} />}
    <section className="visual-panel report-comparison" aria-label="订单收入与成本">
      <h3>订单收入与成本</h3>
      <div className="report-series">{series.map(item => <span key={item.key}>
        <svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="5" fill={item.color} /></svg>
        {item.label}
      </span>)}（元）</div>
      <ReportColumns groups={rows.map(row => ({
        key: row.order_type,
        bars: series.map(item => ({
          start: 0, end: Number(row[item.key]), color: item.color,
          description: row.label + item.label + " " + money(row[item.key]) + " 元",
        })),
        caption: <><b>{row.label}</b>{series.map(item => <span key={item.key} aria-label={item.label + money(row[item.key])}>
          <svg width="8" height="8" aria-hidden><circle cx="4" cy="4" r="4" fill={item.color} /></svg>
          {money(row[item.key])}
        </span>)}</>,
      }))} />
    </section>
  </div>;
}
