import { ReportTrendEmpty } from "@/shared/ui/charts/ReportTrendEmpty";
import { ReportTrendControls } from "@/shared/ui/charts/ReportTrendControls";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useState } from "react";
import type { CycleMonth } from "@/shared/api/types/reporting";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";

export function CycleTrendChart({ months, inspect }: { months: CycleMonth[]; inspect: (month: string) => void }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [selected, setSelected] = useState("");
  const active = months.find(row => row.month === selected) ?? months[months.length - 1];
  const count = months.reduce((sum, row) => sum + row.count, 0);
  const days = months.reduce((sum, row) => sum + row.total_days, 0);
  if (mobile && !active) return <ReportTrendEmpty label="平均订单周期走势">所选期间无已核算订单</ReportTrendEmpty>;
  if (months.length === 1 && active) return <section className="daily-trend" aria-label="平均订单周期走势">
    <ReportTrendControls summary={<>{active.month} · 平均 {(active.total_days / active.count).toFixed(2)} 天 · {active.count} 单</>}
      action={<PermissionButton aria-label="查看当月订单" type="link" permission="report.profit.read" onClick={() => inspect(active.month)}>查订单</PermissionButton>} />
  </section>;
  return <section className="daily-trend" aria-label="平均订单周期走势">
    <div className="daily-trend__header"><h3>平均订单周期走势</h3>
      {count > 0 && <span>区间平均 {(days / count).toFixed(2)} 天 · {count} 单</span>}</div>
    {active ? <><ReportTrendChart monthly label="平均订单周期" unit="天" selectedDate={active.month}
      points={months.map(row => ({
        date: row.month, offset: Number(row.month.slice(0, 4)) * 12 + Number(row.month.slice(5)),
        value: row.total_days / row.count, display: (row.total_days / row.count).toFixed(2), annotation: row.count + " 单",
      }))} onSelectDate={month => { setSelected(month); if (can("report.profit.read")) inspect(month); }} />
      <ReportTrendControls selector={<ToolbarSelect aria-label="周期月份" value={active.month}
        options={months.map(row => ({ value: row.month, label: row.month }))} onChange={value => setSelected(String(value))} />}
        summary={<>{(active.total_days / active.count).toFixed(2)} 天 · {active.count} 单</>}
        action={<PermissionButton type="link" permission="report.profit.read" onClick={() => inspect(active.month)}>查看当月订单</PermissionButton>} />
    </> : <ReportTrendEmpty>所选期间无已核算订单</ReportTrendEmpty>}
  </section>;
}
