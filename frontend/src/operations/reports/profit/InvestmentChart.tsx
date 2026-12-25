import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { useState } from "react";
import type { InvestmentRow } from "@/shared/api/types/reporting";
import { money } from "@/shared/lib/format";
import "./InvestmentChart.css";

const series = [
  { key: "investment", label: "投资款" },
  { key: "withdrawal", label: "利润提取" },
] as const;
type Field = typeof series[number]["key"];

export function InvestmentChart({ rows, inspect, compactEmpty = false }: {
  rows: InvestmentRow[]; compactEmpty?: boolean; inspect?: (month: string, field: Field) => void;
}) {
  const [selected, setSelected] = useState("");
  const months = [...rows].sort((a, b) => a.month.localeCompare(b.month));
  const max = Math.max(0, ...months.flatMap(row => series.map(({ key }) => Math.abs(Number(row[key])))));
  if (compactEmpty && max === 0) return <H5PeriodTrendEmpty label="月度投资款与利润提取">期间无投资款或利润提取</H5PeriodTrendEmpty>;
  return <section className="daily-trend" aria-label="月度投资款与利润提取">
    <h3>月度走势</h3>
    {max === 0 ? <p className="muted">期间无投资款或利润提取</p> : <><div className="investment-chart__legend"><span>投资款</span><span>利润提取</span></div>
    <div className="investment-chart__months">{months.map(row => <div key={row.month}>
      <div className="investment-chart__pair">{series.map(({ key, label }) => {
        const id = row.month + key;
        const description = row.month + " " + label + " " + money(row[key]) + " 元";
        if (Number(row[key]) === 0) return <span key={key} className="investment-chart__zero" aria-label={description} title={description}>0</span>;
        return <button data-series={key} key={key} type="button" disabled={!inspect} aria-label={description} title={description}
          aria-pressed={selected === id} onClick={() => { setSelected(id); inspect?.(row.month, key); }}>
          <svg width="24" height="90" viewBox="0 0 24 90" aria-hidden>
            <rect x="1" y={89 - 88 * Math.abs(Number(row[key])) / max} width="22"
              height={Math.max(1, 88 * Math.abs(Number(row[key])) / max)} rx="2" fill="currentColor" />
          </svg>
        </button>;
      })}</div><small>{row.month}</small>
    </div>)}</div>
    {months.flatMap(row => series.filter(({ key }) => row.month + key === selected)
      .map(({ key, label }) => <span key={selected}>{row.month} · {label} {money(row[key])} 元</span>))}
    </>}
  </section>;
}
