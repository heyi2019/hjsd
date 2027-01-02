import { ReportTrendControls } from "@/shared/ui/charts/ReportTrendControls";
import { ReportTrendEmpty } from "@/shared/ui/charts/ReportTrendEmpty";
import { useState, type ReactNode } from "react";
import { MonthlyCashflowChart } from "./MonthlyCashflowChart";
import { Segmented } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";
import { money } from "../../../shared/lib/format";
import { PermissionButton, HelpHint } from "@/shared/ui";
/** 月度损益趋势，金额只用于绘图定位，显示值仍使用报表原值。 */
import type { MonthlyPnlRow } from "../../../shared/api/types/reporting";
import "./ProfitTrendChart.css";

const studioFields = [["studio_other_income", "工作室收入"], ["studio_expense", "工作室支出"]] as const;
const composition = {
  net_profit: [["recognized_income", "核算收入"], ["recognized_expense", "核算支出"]],
  operating_profit: [["order_profit", "订单利润"], ...studioFields],
  studio_net: studioFields,
} as const;

export function ProfitTrendChart({ rows, amount, initialMetric = "net_profit" }: { initialMetric?: "net_profit" | "operating_profit"; rows: MonthlyPnlRow[]; amount: (metric: "recognized_income" | "recognized_expense" | "order_profit" | "studio_expense" | "studio_other_income", label: string, row: MonthlyPnlRow) => ReactNode }) {
  const mobile = useH5Viewport();
  const [metric, setMetric] = useState<"net_profit" | "operating_profit" | "studio_net" | "cashflow">(initialMetric);
  const [month, choose] = useState<string | null>(null);
  const title = { cashflow: "核算收支趋势", net_profit: "净利润趋势", operating_profit: "经营利润趋势", studio_net: "工作室净收支趋势" }[metric];
  const points = metric === "cashflow" ? [] : rows
    .filter((row) => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) && row[metric] != null && row[metric] !== "" && Number.isFinite(Number(row[metric])))
    .slice().sort((a, b) => a.month.localeCompare(b.month));

  const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const active = points.find(row => row.month === month);
  const heading = <h3><HelpHint label={title} text={title}>按自然月展示所选日期内的数据，仅显示有记录的月份；虚线表示中间有未显示的月份。</HelpHint></h3>;
  return <section aria-label={title} className="profit-trend">
    {mobile ? heading : <div className="desktop-trend__heading">{heading}
      <span className="desktop-trend__unit">单位（元）</span>
    </div>}
    <Segmented aria-label="月度利润指标" value={metric} onChange={setMetric}
      options={[{ label: "净利润", value: "net_profit" }, { label: "经营利润", value: "operating_profit" }, { label: "工作室净收支", value: "studio_net" }, { label: "核算收支", value: "cashflow" }]} />
    {metric === "cashflow" ? <MonthlyCashflowChart rows={rows} amount={amount} month={month} choose={choose} /> : points.length === 1 ? <ReportTrendControls summary={<>{points[0].month} · {money(points[0][metric])} 元</>}
      action={<PermissionButton type="link" permission="report.pnl.read" onClick={() => choose(points[0].month)}>查构成</PermissionButton>} /> : points.length ? <ReportTrendChart selectedDate={month ?? undefined} onSelectDate={choose} key={metric} label={title} unit="元" monthly
      points={points.map(row => ({ date: row.month, offset: monthIndex(row.month), value: Number(row[metric]), display: money(row[metric]) }))} /> : <ReportTrendEmpty>所选期间暂无有效金额</ReportTrendEmpty>}
    {active && metric !== "cashflow" && <section aria-label={title.slice(0, -2) + "构成"}><h4>{active.month} · {title.slice(0, -2)}构成</h4>
      <div className="daily-trend__header">{composition[metric].map(([key, label]) => <span key={key}>{label} {amount(key, label, active)}</span>)}</div></section>}
  </section>;
}
