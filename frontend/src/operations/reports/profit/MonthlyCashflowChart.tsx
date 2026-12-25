import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { ReactNode } from "react";
import type { MonthlyPnlRow } from "@/shared/api/types/reporting";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { MoneyText } from "@/shared/ui";

export type RecognizedMetric = "recognized_income" | "recognized_expense";
const series = [
  { key: "recognized_income", label: "核算收入", color: "var(--chart-1)" },
  { key: "recognized_expense", label: "核算支出", color: "var(--chart-5)" },
] as const;
const monthIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));

export function MonthlyCashflowChart({ rows, month, choose, amount }: {
  rows: MonthlyPnlRow[]; month: string | null; choose: (month: string) => void;
  amount: (metric: RecognizedMetric, label: string, row: MonthlyPnlRow) => ReactNode;
}) {
  const mobile = useH5Viewport();
  const months = rows.filter(row => /^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) && (row.recognized_income != null || row.recognized_expense != null))
    .slice().sort((a, b) => a.month.localeCompare(b.month));
  const active = months.find(row => row.month === month) ?? months[months.length - 1];
  if (!active) return mobile ? <H5PeriodTrendEmpty>所选期间暂无核算收支</H5PeriodTrendEmpty>
    : <p>所选期间暂无核算收支</p>;
  if (months.length === 1) return <div className="monthly-cashflow__readout"><span>{active.month}</span>
    {series.map(({ key, label }) => <span key={key}>{label} {amount(key, label, active)}</span>)}</div>;
  const values = months.flatMap(row => series.flatMap(({ key }) => row[key] == null ? [] : [Number(row[key])]));
  const low = Math.min(0, ...values), high = Math.max(0, ...values);
  const y = (value: number) => 105 - (value - low) / (high - low || 1) * 96;
  const first = monthIndex(months[0].month), span = monthIndex(months[months.length - 1].month) - first;
  const x = (row: MonthlyPnlRow) => span ? 4 + 92 * (monthIndex(row.month) - first) / span : 50;
  return <div className="monthly-cashflow">
    <ToolbarSelect aria-label="收支月份" value={active.month} options={months.map(row => ({ value: row.month, label: row.month }))}
      onChange={value => choose(String(value))} />
    <div className="monthly-cashflow__readout">{series.map(({ key, label, color }) => <span key={key}>
      <svg width="9" height="9" aria-hidden><circle cx="4.5" cy="4.5" r="4.5" fill={color} /></svg>{label} {amount(key, label, active)}</span>)}
      <span>净利润 <MoneyText value={active.net_profit} /></span></div>
    <div className="monthly-cashflow__plot">
    <div className="monthly-cashflow__scale" aria-label="收支金额轴（元）"><small>{high.toLocaleString()}</small>
      {high !== low && <small>{low.toLocaleString()}</small>}</div>
    <svg aria-label="月度核算收支对比" role="img" viewBox="0 0 100 112" preserveAspectRatio="none"
      onClick={event => {
        const bounds = event.currentTarget.getBoundingClientRect();
        const position = (event.clientX - bounds.left) * 100 / bounds.width;
        choose(months.reduce((a, b) => Math.abs(x(a) - position) <= Math.abs(x(b) - position) ? a : b).month);
      }}>
      <line x1="0" x2="100" y1={y(high)} y2={y(high)} stroke="var(--color-border)" vectorEffect="non-scaling-stroke" />
      <line x1="0" x2="100" y1={y(0)} y2={y(0)} stroke="var(--color-border)" />
      {span > 0 && <line x1={x(active)} x2={x(active)} y1="3" y2="108" stroke="var(--color-text-secondary)" strokeDasharray="1 3" />}
      {series.map(({ key, color }, index) => <g key={key} stroke={color} fill={color}>
        {months.map((row, i) => {
          if (row[key] == null) return null;
          const valueY = y(Number(row[key]));
          if (!span) return <rect key={key} x={32 + index * 22} y={Math.min(valueY, y(0))} width="14" height={Math.abs(valueY - y(0))} />;
          const prev = months[i - 1];
          return <g key={row.month}>{prev?.[key] != null && <line x1={x(prev)} y1={y(Number(prev[key]))} x2={x(row)} y2={valueY}
            vectorEffect="non-scaling-stroke" strokeWidth="2" strokeDasharray={monthIndex(row.month) - monthIndex(prev.month) > 1 ? "4 4" : undefined} />}
            <line x1={x(row)} x2={x(row)} y1={valueY} y2={valueY + .1} strokeLinecap="round" strokeWidth="5" vectorEffect="non-scaling-stroke" /></g>;
        })}
      </g>)}
    </svg></div>
    <div className="monthly-cashflow__dates"><small>{months[0].month}</small>{span > 0 && <small>{months[months.length - 1].month}</small>}</div>
  </div>;
}
