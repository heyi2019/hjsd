import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { Permission } from "@/shared/state/session";
import { useState } from "react";
import type { MonthlyAmount } from "@/shared/api/types/reporting";
import { money } from "@/shared/lib/format";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ReportTrendChart } from "./ReportTrendChart";

export function MonthlyAmountTrend({ title, months, inspect, permission = "report.read" }: {
  title: string; permission?: Permission; months: MonthlyAmount[]; inspect: (month: string) => void;
}) {
  const mobile = useH5Viewport();
  const [selected, setSelected] = useState("");
  const active = months.find(row => row.month === selected) ?? months[months.length - 1];
  function open(month: string) {
    setSelected(month);
    inspect(month);
  }
  if (mobile && !active) return <H5PeriodTrendEmpty label={title}>所选期间暂无订单</H5PeriodTrendEmpty>;
  return <section className="daily-trend" aria-label={title}><h3>{title}</h3>
    {active ? <>
      <ReportTrendChart monthly singlePointAction label={title} unit="元" selectedDate={active.month} onSelectDate={open}
        points={months.map(({ month, count, amount }) => ({
          date: month, offset: Number(month.slice(0, 4)) * 12 + Number(month.slice(5)),
          value: Number(amount), display: money(amount), annotation: count + " 单",
        }))} />
      <div className="daily-trend__header monthly-amount-trend__controls"><ToolbarSelect aria-label="查账月份" value={active.month}
        options={months.map(({ month }) => ({ value: month, label: month }))} onChange={value => setSelected(String(value))} />
        <span>{money(active.amount)} 元 · {active.count} 单</span>
        <PermissionButton type="link" permission={permission} onClick={() => open(active.month)}>查看当月订单</PermissionButton>
      </div>
    </> : <p>所选期间暂无订单</p>}
  </section>;
}
