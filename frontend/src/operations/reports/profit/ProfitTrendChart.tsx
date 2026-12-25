import { useState, type ReactNode } from "react";
import { MonthlyCashflowChart, type RecognizedMetric } from "./MonthlyCashflowChart";
import { Segmented } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReportTrendChart } from "../charts/ReportTrendChart";
import { money } from "../../../shared/lib/format";
import { HelpHint } from "@/shared/ui";
/** 月度损益趋势，金额只用于绘图定位，显示值仍使用报表原值。 */
import type { MonthlyPnlRow } from "../../../shared/api/types/reporting";
import "./ProfitTrendChart.css";

export function ProfitTrendChart({ rows, amount }: { rows: MonthlyPnlRow[]; amount: (metric: RecognizedMetric, label: string, row: MonthlyPnlRow) => ReactNode }) {
  const mobile = useH5Viewport();
  const [metric, setMetric] = useState<"net_profit" | "operating_profit" | "cashflow">("net_profit");
  const [month, choose] = useState<string | null>(null);
  const title = metric === "cashflow" ? "核算收支趋势" : metric === "net_profit" ? "净利润趋势" : "经营利润趋势";
  const points = metric === "cashflow" ? [] : rows
    .filter((row) => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) && row[metric] != null && row[metric] !== "" && Number.isFinite(Number(row[metric])))
    .slice().sort((a, b) => a.month.localeCompare(b.month));

  const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const heading = <h3>{title}<HelpHint label={title}>按自然月展示所选日期内的数据，仅显示有记录的月份；虚线表示中间有未显示的月份。</HelpHint></h3>;
  return <section aria-label={title} className="profit-trend">
    {mobile ? heading : <div className="desktop-trend__heading">{heading}
      <span className="desktop-trend__unit">按自然月统计 · 单位（元）</span>
    </div>}
    <Segmented aria-label="月度利润指标" value={metric} onChange={setMetric}
      options={[{ label: "净利润", value: "net_profit" }, { label: "经营利润", value: "operating_profit" }, { label: "核算收支", value: "cashflow" }]} />
    {metric === "cashflow" ? <MonthlyCashflowChart rows={rows} amount={amount} month={month} choose={choose} /> : points.length ? <ReportTrendChart key={metric} label={title} unit="元" monthly
      points={points.map(row => ({ date: row.month, offset: monthIndex(row.month), value: Number(row[metric]), display: money(row[metric]) }))} /> : <p className="muted">所选期间暂无有效金额</p>}
  </section>;
}
