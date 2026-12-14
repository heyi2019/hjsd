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

export function MetricRing({ title, items, money = false }: { title: string; items: Datum[]; money?: boolean }) {
  const total = items.reduce((sum, item) => sum + Number(item.value), 0);
  if (!(total > 0) || items.some(item => Number(item.value) < 0)) return null;
  let offset = 0;
  return <section className="visual-panel">
    <h3>{title}</h3>
    <div className="visual-ring">
      <svg viewBox="0 0 120 120" aria-hidden>
        {items.map(({ value }, index) => {
          const size = 100 * Number(value) / total;
          const start = offset;
          offset += size;
          return <circle key={index} cx="60" cy="60" r="50" fill="none" strokeWidth="15"
            stroke={palette[index % palette.length]} pathLength="100" transform="rotate(-90 60 60)"
            strokeDasharray={`${size} ${100 - size}`} strokeDashoffset={-start} />;
        })}
      </svg>
      <div className="visual-ring__legend">{items.map(({ label, value }, index) =>
        <div key={index}><svg width="10" height="10" aria-hidden><circle cx="5" cy="5" r="5" fill={palette[index % palette.length]} /></svg>{label}
          <b>{money ? <MoneyText value={value} /> : value}</b>
        </div>)}</div>
    </div>
  </section>;
}
