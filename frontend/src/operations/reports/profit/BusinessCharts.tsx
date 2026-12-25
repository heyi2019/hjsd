import type { BusinessPnlReport } from "../../../shared/api/types/reporting";
import { money } from "../../../shared/lib/format";
import { ORDER_TYPE_LABEL } from "../../../shared/lib/labels";
import { ReportBars } from "../charts/ReportBars";

export function BusinessCharts({ report, selected, open }: { report: BusinessPnlReport; selected: string | null; open?: (key: string, target: HTMLElement) => void }) {
  if (!report.items.length) return null;
  const rows = report.items.map(row => ({ ...row, label: ORDER_TYPE_LABEL[row.order_type] ?? row.order_type }));
  return <ReportBars permission="report.profit.read" title="各业务订单利润" selected={selected} centered rows={rows.map(row => ({
    key: row.order_type, label: row.label, value: Number(row.main_profit), display: money(row.main_profit) + " 元",
    onOpen: open && row.order_count ? target => open(row.order_type, target) : undefined,
  }))} />;
}
