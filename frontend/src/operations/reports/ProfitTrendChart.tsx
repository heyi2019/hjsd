import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DesktopTrendChart } from "./DesktopTrendChart";
import { money } from "../../shared/lib/format";
import { HelpHint } from "@/shared/ui";
/** 月度净利润趋势，金额只用于绘图定位，显示值仍使用报表原值。 */
import type { MonthlyPnlRow } from "../../shared/api/types/reporting";
import "./ProfitTrendChart.css";

export function ProfitTrendChart({ rows }: { rows: MonthlyPnlRow[] }) {
  const mobile = useH5Viewport();
  const points = rows
    .filter((row) => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) && row.net_profit != null && row.net_profit !== "" && Number.isFinite(Number(row.net_profit)))
    .slice().sort((a, b) => a.month.localeCompare(b.month));
  if (!points.length) return null;

  const values = points.map((row) => Number(row.net_profit));
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const y = (value: number) => 15 + (high - value) / span * 125;
  const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const months = points.map((row) => monthIndex(row.month));
  const monthSpan = months[months.length - 1] - months[0];
  const x = (index: number) => monthSpan === 0 ? 300 : 30 + (months[index] - months[0]) * 540 / monthSpan;
  const description = points.map((row) => `${row.month}：${row.net_profit}`).join("；");

  const heading = <h3>净利润趋势<HelpHint label="净利润趋势">按自然月展示所选日期内的数据，仅显示有记录的月份；虚线表示中间有未显示的月份。</HelpHint></h3>;
  return <section aria-label="净利润趋势" className="profit-trend">
    {mobile ? heading : <div className="desktop-trend__heading">{heading}
      <span className="desktop-trend__unit">按自然月统计 · 单位（元）</span>
    </div>}
    {!mobile ? <DesktopTrendChart label="净利润趋势" unit="元" monthly
      points={points.map((point, i) => ({ date: point.month, offset: months[i], value: values[i], display: money(point.net_profit) }))} />
      : <svg role="img" aria-label="净利润趋势" viewBox="0 0 600 175" preserveAspectRatio="none">
      <desc>{description}</desc>
      <line x1="30" x2="570" y1={y(0)} y2={y(0)} className="profit-trend__zero" />
      <text x="26" y={y(0)} textAnchor="end" dominantBaseline="middle">0</text>
      {points.slice(1).map((row, index) => <line key={row.month} x1={x(index)} y1={y(values[index])} x2={x(index + 1)} y2={y(values[index + 1])} className={months[index + 1] - months[index] > 1 ? "profit-trend__line profit-trend__line--gap" : "profit-trend__line"} />)}
      {points.map((row, index) => <circle key={row.month} cx={x(index)} cy={y(values[index])} r="4" className="profit-trend__point"><title>{row.month}：{row.net_profit}</title></circle>)}
      <text x={points.length === 1 ? 300 : 30} y="165" textAnchor={points.length === 1 ? "middle" : "start"}>{points[0].month}</text>
      {points.length > 1 ? <text x="570" y="165" textAnchor="end">{points[points.length - 1].month}</text> : null}
    </svg>}
  </section>;
}
