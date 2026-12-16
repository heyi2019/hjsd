import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ReportTrendChart } from "../charts/ReportTrendChart";
import { money } from "../../../shared/lib/format";
import { HelpHint } from "@/shared/ui";
/** 月度净利润趋势，金额只用于绘图定位，显示值仍使用报表原值。 */
import type { MonthlyPnlRow } from "../../../shared/api/types/reporting";
import "./ProfitTrendChart.css";

export function ProfitTrendChart({ rows }: { rows: MonthlyPnlRow[] }) {
  const mobile = useH5Viewport();
  const points = rows
    .filter((row) => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) && row.net_profit != null && row.net_profit !== "" && Number.isFinite(Number(row.net_profit)))
    .slice().sort((a, b) => a.month.localeCompare(b.month));
  if (!points.length) return null;

  const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const heading = <h3>净利润趋势<HelpHint label="净利润趋势">按自然月展示所选日期内的数据，仅显示有记录的月份；虚线表示中间有未显示的月份。</HelpHint></h3>;
  return <section aria-label="净利润趋势" className="profit-trend">
    {mobile ? heading : <div className="desktop-trend__heading">{heading}
      <span className="desktop-trend__unit">按自然月统计 · 单位（元）</span>
    </div>}
    <ReportTrendChart label="净利润趋势" unit="元" monthly
      points={points.map(row => ({ date: row.month, offset: monthIndex(row.month), value: Number(row.net_profit), display: money(row.net_profit) }))} />
  </section>;
}
