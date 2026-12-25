import { HelpHint } from "@/shared/ui/HelpHint";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "@/shared/state/session";
import { Segmented } from "antd";
import { useState } from "react";
import type { LossDay } from "@/shared/api/types/reporting";
import { formatHundredths, hundredths } from "@/shared/lib/money";
import { money } from "@/shared/lib/format";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ReportTrendChart } from "./ReportTrendChart";

export function LossTrendChart({ days, longPeriod, inspect }: { days: LossDay[]; longPeriod: boolean; inspect: (day: string, monthly: boolean) => void }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [metric, setMetric] = useState<"profit" | "count">("profit");
  const [selected, setSelected] = useState("");
  const [unit, setUnit] = useState<"day" | "month">(longPeriod ? "month" : "day");
  const monthly = unit === "month";
  const months = new Map<string, LossDay>();
  if (monthly) for (const row of days) {
    const month = row.day.slice(0, 7);
    const point = months.get(month) ?? { day: month, count: 0, profit: "0.00" };
    point.count += row.count;
    point.profit = formatHundredths((hundredths(point.profit) ?? 0n) + (hundredths(row.profit) ?? 0n));
    months.set(month, point);
  }
  const points = monthly ? [...months.values()] : days;
  const day = points.find(row => row.day === selected) ?? points[points.length - 1];
  const label = metric === "profit" ? "亏损金额" : "亏损单数";
  return <section className="daily-trend" aria-label="亏损走势">
    <div className="daily-trend__header"><h3><HelpHint label="亏损走势" text="亏损走势">仅展示有亏损订单的月份或核算日。</HelpHint></h3>
      <Segmented aria-label="亏损统计粒度" value={unit} onChange={setUnit}
        options={[{ value: "day", label: "按日" }, { value: "month", label: "按月" }]} />
      <Segmented aria-label="亏损指标" value={metric} onChange={setMetric}
        options={[{ value: "profit", label: "亏损金额" }, { value: "count", label: "亏损单数" }]} /></div>
    {day ? <><ReportTrendChart monthly={monthly} singlePointAction label={label + "走势"} unit={metric === "profit" ? "元" : "单"}
      selectedDate={day.day} onSelectDate={value => {
        setSelected(value);
        if (can("report.profit.read")) inspect(value, monthly);
      }} points={points.map(row => ({
        date: row.day, offset: monthly ? Number(row.day.slice(0, 4)) * 12 + Number(row.day.slice(5)) : Date.parse(row.day) / 86400000, value: Number(row[metric]),
        display: metric === "profit" ? money(row.profit) : String(row.count),
      }))} />
      <div className="daily-trend__header"><ToolbarSelect aria-label={monthly ? "亏损月份" : "亏损核算日"} value={day.day}
        options={points.map(row => ({ value: row.day, label: row.day }))} onChange={value => setSelected(String(value))} />
        <span>{money(day.profit)} 元 · {day.count} 单</span>
        <PermissionButton type="link" permission="report.profit.read" onClick={() => inspect(day.day, monthly)}>查看当{monthly ? "月" : "日"}亏损单</PermissionButton></div>
    </> : mobile ? <H5PeriodTrendEmpty>所选期间无亏损订单</H5PeriodTrendEmpty> : <p>所选期间无亏损订单</p>}
  </section>;
}
