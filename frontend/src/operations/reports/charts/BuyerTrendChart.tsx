import { ReportTrendEmpty } from "@/shared/ui/charts/ReportTrendEmpty";
import { ReportTrendControls } from "@/shared/ui/charts/ReportTrendControls";
import { useState } from "react";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";

export function BuyerTrendChart({ months, total, inspect }: {
  months: { month: string; count: number }[]; total: number; inspect: (month: string) => void;
}) {
  const { can } = useSession();
  const [selected, choose] = useState("");
  const active = months.find(point => point.month === selected) ?? months[months.length - 1];
  if (months.length === 1 && active) return <section className="daily-trend" aria-label="月度成交买家数">
    <ReportTrendControls summary={<>{active.month} · 成交买家 {active.count} 人</>}
      action={<PermissionButton aria-label="查看买家名单" type="link" permission="customer.read" onClick={() => inspect(active.month)}>查名单</PermissionButton>} />
  </section>;
  return <section className="daily-trend" aria-label="月度成交买家数">
    <div className="daily-trend__header"><h3>月度成交买家数</h3><span>期间去重 {total} 人</span></div>
    {active ? <><ReportTrendChart monthly singlePointAction label="成交买家数走势" unit="人" selectedDate={active.month}
      onSelectDate={month => { choose(month); if (can("customer.read")) inspect(month); }}
      points={months.map(row => ({ date: row.month, offset: Number(row.month.slice(0, 4)) * 12 + Number(row.month.slice(5)),
        value: row.count, display: String(row.count) }))} />
      <ReportTrendControls selector={<ToolbarSelect aria-label="成交月份" value={active.month} onChange={value => choose(String(value))}
        options={months.map(({ month }) => ({ label: month, value: month }))} />}
        summary={<>{active.count} 人</>} action={<PermissionButton type="link" permission="customer.read" onClick={() => inspect(active.month)}>查看买家名单</PermissionButton>} />
    </> : <ReportTrendEmpty>期间没有可计入的成交买家</ReportTrendEmpty>}
  </section>;
}
