import { MetricArt } from "@/shared/ui/MetricArt";
import { HelpHint, MoneyText, StatRow } from "@/shared/ui";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import "./H5FundsPie.css";

const colors = ["var(--chart-1)", "var(--chart-3)", "var(--chart-5)", "var(--chart-4)"];

/** 只为画环形图计算比例，金额全部取服务端的扣重结果。 */
export function H5FundsPie({ total, items, asOf }: {
  total: string;
  items: { label: string; value: string }[];
  asOf: string;
}) {
  const base = Number(total);
  const showShares = base > 0 && Number.isFinite(base) && items.every(item => Number(item.value) >= 0);
  let end = 0;
  const slices = items.map((item, index) => {
    const share = showShares ? Number(item.value) / base * 100 : 0;
    const start = end;
    end += share;
    return { ...item, share, color: colors[index], start };
  });
  return <div className="h5-funds-pie">
    <div className={`h5-funds-pie__top ${h5FinanceTotalsClass(total) ?? ""}`}>
      <div>
        <div className="h5-funds-pie__title">
          <MetricArt illustration={["wallet", "blue"]} />资金总额
          <HelpHint label="资金构成">库存占用为在途成本扣除重复押金。分期资金占用按未结束的分期逐单计算尚未收回的投入，已回本按零计。</HelpHint>
        </div>
        <MoneyText value={total} yuan strong />
        <span className="muted">截至 {asOf}</span>
      </div>
      {showShares && <svg className="h5-funds-pie__disc" viewBox="0 0 100 100" role="img"
        aria-label={`资金构成，${slices.map(s => s.label + " " + s.share.toFixed(1) + "%").join("，")}`}>
        <circle className="h5-funds-pie__track" cx="50" cy="50" r="40" fill="none" strokeWidth="15" />
        {slices.map(({ label, share, color, start }) => share > 0 && (
          <circle key={label} cx="50" cy="50" r="40" pathLength="100" fill="none" stroke={color}
            strokeWidth="15" strokeDasharray={`${share} 100`} strokeDashoffset={-start} transform="rotate(-90 50 50)" />
        ))}
        <text x="50" y="54" textAnchor="middle">资金构成</text>
      </svg>}
    </div>
    <StatRow className={h5FinanceTotalsClass(...items.map(item => item.value))}
      items={slices.map(({ label, value, share, color }) => ({
        label, amount: value, yuan: true,
        icon: showShares ? <span className="h5-funds-pie__share">
          <svg width="8" height="8" aria-hidden><circle cx="4" cy="4" r="4" fill={color} /></svg>
          {share.toFixed(1)}%
        </span> : undefined,
      }))} />
    {!showShares && <p className="muted">资金总额为零或含负数，仅展示金额</p>}
  </div>;
}
