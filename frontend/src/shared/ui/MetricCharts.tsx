import { Tooltip } from "antd";
import { Fragment, type ReactNode } from "react";
import { money as formatMoney } from "../lib/format";
import { MoneyText } from "./MoneyText";

const palette = ["var(--desk-blue)", "var(--desk-mint)", "var(--desk-amber)", "var(--desk-accent)"];
type Datum = { label: string; value: string | number };

// Number 只用于 SVG 坐标。金额展示始终传递原值。
export function MetricBars({ title, help, items }: { title: string; help?: ReactNode; items: Datum[] }) {
  const scale = items.reduce((max, item) => Math.max(max, Math.abs(Number(item.value)) || 0), 0);

  return <section className="visual-panel">
    <h3 aria-label={help ? title : undefined}>{title}{help}</h3>
    {!items.length && <p className="muted">暂无明细</p>}
    <div className="visual-bars">{items.map(({ label, value }, index) => {
      const ratio = scale ? Math.abs(Number(value)) / scale : 0;
      return <Tooltip key={index} title={label + " · " + formatMoney(value) + " 元"} trigger={["hover", "focus"]}>
        <div className="visual-bar" tabIndex={0}>
          <span>{label}</span>
          <span className="visual-bar__track"><svg aria-hidden viewBox="0 0 100 12" preserveAspectRatio="none">
            <rect width={100 * ratio || 0} height="12" fill={Number(value) < 0 ? "var(--color-error)" : palette[index % palette.length]} />
          </svg></span>
          <MoneyText value={value} />
        </div>
      </Tooltip>;
    })}</div>
  </section>;
}

export function MetricRing({ title, help, total, caption, items, money = false, children }: {
  title: string;
  total: number | string;
  caption: string;
  items: Datum[];
  money?: boolean;
  help?: ReactNode;
  children?: ReactNode;
}) {
  const base = Number(total);
  const negative = items.some(item => Number(item.value) < 0);
  const showShares = Number.isFinite(base) && base > 0 && !negative;
  const display = money ? formatMoney(total) : String(total);
  let offset = 0;
  const segments = items.map((item, index) => {
    const share = showShares ? Number(item.value) / base * 100 : 0;
    const start = offset;
    offset += share;
    const formatted = money ? formatMoney(item.value) + " 元" : item.value + " 单";
    const description = item.label + " · " + formatted + (showShares ? "（" + share.toFixed(1) + "%）" : "");
    return { ...item, description, start, share, color: palette[index % palette.length] };
  });
  return <section className="visual-panel metric-composition" aria-label={title}>
    <h3 aria-label={help ? title : undefined}>{title}{help}</h3>
    <div className="visual-ring">
      <div className="visual-ring__dial">
        <svg viewBox="0 0 120 120" aria-hidden>
          <circle cx="60" cy="60" r="50" fill="none" stroke="var(--visual-chart-track, var(--desk-fill))" strokeWidth="14" />
          {segments.map(({ label, description, share, start, color }) => share > 0 && (
            <circle key={label} cx="60" cy="60" r="50" fill="none" strokeWidth="14"
              stroke={color} pathLength="100" transform="rotate(-90 60 60)"
              strokeDasharray={`${share} ${100 - share}`} strokeDashoffset={-start}><title>{description}</title></circle>
          ))}
        </svg>
        <div className="visual-ring__center" data-length={display.length > 12 ? "long" : display.length > 8 ? "medium" : "short"}>
          <strong title={display}>{display.split(",").map((part, index) =>
            <Fragment key={index}>{index > 0 && <>,<wbr /></>}{part}</Fragment>)}</strong>
          <span>{caption}</span>
        </div>
      </div>
      <div className="visual-ring__legend">{segments.map(({ label, value, share, color, description }) =>
        <Tooltip key={label} title={description} trigger={["hover", "focus"]}>
          <div tabIndex={0}>
            <svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="5" fill={color} /></svg>
            <span>{label}</span>
            <b>{money ? formatMoney(value) : `${value} 单`}</b>
            {showShares && <span className="visual-ring__share">{share.toFixed(1)}%</span>}
          </div>
        </Tooltip>)}
        {base === 0 && !negative && <span className="muted">合计为零，暂无占比</span>}
        {negative && <span>含负数，仅展示金额</span>}
      </div>
    </div>
    {children}
  </section>;
}
