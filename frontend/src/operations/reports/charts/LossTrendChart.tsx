import { useSession } from "@/shared/state/session";
import { Segmented } from "antd";
import { useState } from "react";
import type { LossDay } from "@/shared/api/types/reporting";
import { money } from "@/shared/lib/format";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { ReportTrendChart } from "./ReportTrendChart";

export function LossTrendChart({ days, inspect }: { days: LossDay[]; inspect: (day: string) => void }) {
  const { can } = useSession();
  const [metric, setMetric] = useState<"profit" | "count">("profit");
  const [selected, setSelected] = useState("");
  const day = days.find(row => row.day === selected) ?? days[days.length - 1];
  const label = metric === "profit" ? "亏损金额" : "亏损单数";
  return <section className="daily-trend" aria-label="亏损走势">
    <div className="daily-trend__header"><h3>亏损走势</h3>
      <Segmented aria-label="亏损指标" value={metric} onChange={setMetric}
        options={[{ value: "profit", label: "亏损金额" }, { value: "count", label: "亏损单数" }]} /></div>
    {day ? <><ReportTrendChart label={label + "走势"} unit={metric === "profit" ? "元" : "单"}
      selectedDate={day.day} onSelectDate={value => {
        setSelected(value);
        if (can("report.profit.read")) inspect(value);
      }} points={days.map(row => ({
        date: row.day, offset: Date.parse(row.day) / 86400000, value: Number(row[metric]),
        display: metric === "profit" ? money(row.profit) : String(row.count),
      }))} />
      <div className="daily-trend__header"><ToolbarSelect aria-label="亏损核算日" value={day.day}
        options={days.map(row => ({ value: row.day, label: row.day }))} onChange={value => setSelected(String(value))} />
        <span>{money(day.profit)} 元 · {day.count} 单</span>
        <PermissionButton type="link" permission="report.profit.read" onClick={() => inspect(day.day)}>查看当日亏损单</PermissionButton></div>
      <small>仅展示有亏损订单的核算日</small></> : <p>所选期间无亏损订单</p>}
  </section>;
}
