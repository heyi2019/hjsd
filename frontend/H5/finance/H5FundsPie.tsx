import "./H5FundsPie.css";

const colors = ["var(--chart-1)", "var(--chart-3)", "var(--chart-5)", "var(--chart-4)"];

export function H5FundsPie({ total, items }: { total: string; items: { label: string; value: string }[] }) {
  const base = Number(total);
  if (!(base > 0) || !Number.isFinite(base) || items.some(item => !(Number(item.value) >= 0))) {
    return <p className="muted">资金总额为零或含负数，仅展示金额</p>;
  }
  let end = 0;
  const slices = items.map(({ label, value }, index) => {
    const share = Number(value) / base * 100;
    const start = end;
    end += share;
    return { label, share, color: colors[index], start };
  });
  return <div className="h5-funds-pie" role="img" aria-label={`资金构成，${slices.map(s => s.label + " " + s.share.toFixed(1) + "%").join("，")}`}>
    <svg className="h5-funds-pie__disc" viewBox="0 0 100 100" aria-hidden>
      <circle className="h5-funds-pie__track" cx="50" cy="50" r="39" fill="none" strokeWidth="18" />
      {slices.map(({ label, share, color, start }) => share > 0 && (
        <circle key={label} className="h5-funds-pie__slice" cx="50" cy="50" r="25" pathLength="100" fill="none" stroke={color}
          strokeWidth="50" strokeDasharray={`${share} 100`} strokeDashoffset={-start} transform="rotate(-90 50 50)" />
      ))}
    </svg>
    <div className="h5-funds-pie__legend">
      {slices.map(({ label, share, color }) => <div key={label}>
        <svg width="8" height="8" aria-hidden><circle cx="4" cy="4" r="4" fill={color} /></svg>
        <span>{label}</span>
        <strong>{share.toFixed(1)}%</strong>
      </div>)}
    </div>
  </div>;
}
