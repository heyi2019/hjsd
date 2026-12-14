import type { ReactNode } from "react";
import { money as formatMoney } from "../lib/format";
import { MoneyText } from "./MoneyText";

const palette = ["var(--desk-blue)", "var(--desk-mint)", "var(--desk-amber)", "var(--desk-accent)"];
type Datum = { label: string; value: string | number };

// Number 只用于 SVG 坐标。金额展示始终传递原值。
export function MetricBars({ title, items }: { title: string; items: Datum[] }) {
  const scale = items.reduce((max, item) => Math.max(max, Math.abs(Number(item.value)) || 0), 0);
  if (!items.length) return null;
  return <section className="visual-panel">
    <h3>{title}</h3>
    <div className="visual-bars">{items.map(({ label, value }, index) => {
      const ratio = scale ? Math.abs(Number(value)) / scale : 0;
      return <div key={index} className="visual-bar">
        <span>{label}</span>
        <span className="visual-bar__track"><svg aria-hidden viewBox="0 0 100 12" preserveAspectRatio="none">
          <rect width={100 * ratio || 0} height="12" fill={Number(value) < 0 ? "var(--color-error)" : palette[index % palette.length]} />
        </svg></span>
        <MoneyText value={value} />
      </div>;
    })}</div>
  </section>;
}

export function MetricRing({ title, total, caption, items, money = false, children }: {
  title: string;
  total: number | string;
  caption: string;
  items: Datum[];
  money?: boolean;
  children?: ReactNode;
}) {
  const base = Number(total);
  const negative = items.some(item => Number(item.value) < 0);
  const showShares = base > 0 && !negative;
  const display = money ? formatMoney(total) : String(total);
  let offset = 0;
  const segments = items.map((item, index) => {
    const share = showShares ? Number(item.value) / base * 100 : 0;
    const start = offset;
    offset += share;
    return { ...item, start, share, color: palette[index % palette.length] };
  });
  return <section className="visual-panel metric-composition" aria-label={title}>
    <h3>{title}</h3>
    <div className="visual-ring">
      <div className="visual-ring__dial">
        <svg viewBox="0 0 120 120" aria-hidden>
          <circle cx="60" cy="60" r="50" fill="none" stroke="var(--desk-fill)" strokeWidth="14" />
          {segments.map(({ label, share, start, color }) => share > 0 && (
            <circle key={label} cx="60" cy="60" r="50" fill="none" strokeWidth="14"
              stroke={color} pathLength="100" transform="rotate(-90 60 60)"
              strokeDasharray={`${share} ${100 - share}`} strokeDashoffset={-start} />
          ))}
        </svg>
        <div className="visual-ring__center" data-length={display.length > 12 ? "long" : display.length > 8 ? "medium" : "short"}>
          <strong title={display}>{display}</strong>
          <span>{caption}</span>
        </div>
      </div>
      <div className="visual-ring__legend">{segments.map(({ label, value, share, color }) =>
        <div key={label}>
          <svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="5" fill={color} /></svg>
          <span>{label}</span>
          <b>{money ? formatMoney(value) : `${value} 单`}</b>
          {showShares && <span className="visual-ring__share">{share.toFixed(1)}%</span>}
        </div>)}
        {negative && <span>含负数，仅展示金额</span>}
      </div>
    </div>
    {children}
  </section>;
}
