import type { BusinessPnlReport } from "../../../shared/api/types/reporting";
import { money } from "../../../shared/lib/format";
import { ORDER_TYPE_LABEL } from "../../../shared/lib/labels";
import { ReportBars } from "../charts/ReportBars";
import { ReportColumns } from "../charts/ReportColumns";

export function BusinessCharts({ report, mobile, selected, open }: { report: BusinessPnlReport; mobile: boolean; selected: string | null; open?: (key: string) => void }) {
  if (!report.items.length) return null;
  const rows = report.items.map(row => ({ ...row, label: ORDER_TYPE_LABEL[row.order_type] ?? row.order_type }));
  const series = [
    { key: "main_income", label: "订单收入", color: "var(--desk-blue)" },
    { key: "cost", label: "支出", color: "var(--desk-mint)" },
  ] as const;
  const profits = <ReportBars permission="report.profit.read" title="各业务订单利润" selected={selected} centered rows={rows.map(row => ({
    key: row.order_type, label: row.label, value: Number(row.main_profit), display: money(row.main_profit) + " 元",
    onOpen: open && row.order_count ? () => open(row.order_type) : undefined,
  }))} />;
  if (mobile) return profits;
  return <div className="desktop-visuals">{profits}
    <section className="visual-panel report-comparison" aria-label="订单收入与支出">
      <h3>订单收入与支出</h3>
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
