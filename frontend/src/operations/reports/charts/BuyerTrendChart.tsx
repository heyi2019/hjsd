import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useState } from "react";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ReportTrendChart } from "./ReportTrendChart";

export function BuyerTrendChart({ months, total, inspect }: {
  months: { month: string; count: number }[]; total: number; inspect: (month: string) => void;
}) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [selected, choose] = useState("");
  const active = months.find(point => point.month === selected) ?? months[months.length - 1];
  if (months.length === 1 && active) return <section className="daily-trend" aria-label="月度成交买家数">
    <div className="daily-trend__header"><span>{active.month} · 成交买家 {active.count} 人</span>
      <PermissionButton aria-label="查看买家名单" type="link" permission="customer.read" onClick={() => inspect(active.month)}>查名单</PermissionButton></div>
  </section>;
  return <section className="daily-trend" aria-label="月度成交买家数">
    <div className="daily-trend__header"><h3>月度成交买家数</h3><span>期间去重 {total} 人</span></div>
    {active ? <><ReportTrendChart monthly singlePointAction label="成交买家数走势" unit="人" selectedDate={active.month}
      onSelectDate={month => { choose(month); if (can("customer.read")) inspect(month); }}
      points={months.map(row => ({ date: row.month, offset: Number(row.month.slice(0, 4)) * 12 + Number(row.month.slice(5)),
        value: row.count, display: String(row.count) }))} />
      <div className="daily-trend__header"><ToolbarSelect aria-label="成交月份" value={active.month} onChange={value => choose(String(value))}
        options={months.map(({ month }) => ({ label: month, value: month }))} />
        <span>{active.count} 人</span><PermissionButton type="link" permission="customer.read" onClick={() => inspect(active.month)}>查看买家名单</PermissionButton></div>
    </> : mobile ? <H5PeriodTrendEmpty>期间没有可计入的成交买家</H5PeriodTrendEmpty> : <p>期间没有可计入的成交买家</p>}
  </section>;
}
