import { HelpHint } from "@/shared/ui/HelpHint";
import { useId, type ReactNode } from "react";
import { fundsComposition } from "@/finance/overview/fundsComposition";
import { MoneyText, StatRow } from "@/shared/ui";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import { H5FundsWallet } from "./H5FundsWallet";
import "./H5FundsPie.css";

const colors = ["var(--funds-available)", "var(--funds-inventory)", "var(--funds-deposit)", "var(--funds-installment)"];

/** 环图按比例绘制弧长和标签。分项金额与资金总额直接取自服务端。 */
export function H5FundsPie({ total, items, asOf, help }: {
  help: ReactNode;
  total: string;
  items: { label: string; onClick?: () => void; value: string }[];
  asOf: string;
}) {
  const id = useId();
  const { showShares, slices: portions, matchesTotal } = fundsComposition(total, items);
  const slices = portions.map((slice, index) => ({
    ...slice,
    color: colors[index],
    angle: (slice.start + slice.share / 2) * Math.PI / 50,
  }));
  return <div className="h5-funds-pie">
    <div className={`h5-funds-pie__top ${h5FinanceTotalsClass(total) ?? ""}`}>
      <div>
        <div className="h5-funds-pie__title">
          <H5FundsWallet coin /><HelpHint label="资金构成" text="资金总额">{help}</HelpHint>
        </div>
        <MoneyText value={total} yuan strong />
        <span className="muted">截至 {asOf}</span>
      </div>
      {showShares && <svg className="h5-funds-pie__disc" viewBox="0 0 128 128" role="img"
        aria-label={`资金构成，${slices.map(s => s.label + " " + s.precisePercent.replace(/^</, "不足")).join("，")}`}>
        <defs>
          <linearGradient id={id} x1="0" x2="1" y1="0" y2="1">
            <stop stopColor="white" stopOpacity=".2" /><stop offset="1" stopColor="white" stopOpacity="0" />
          </linearGradient>
        </defs>
        {slices.map(({ label, share, color, start }) => share > 0 && (
          <circle key={label} cx="64" cy="64" r="50" pathLength="100" fill="none" stroke={color}
            strokeWidth="27" strokeDasharray={`${share === 100 ? share : share - Math.min(0.32, share / 5)} 100`}
            strokeDashoffset={-start} transform="rotate(-90 64 64)" />
        ))}
        <circle cx="64" cy="64" r="50" fill="none" stroke={`url(#${id})`} strokeWidth="27" />
        <text x="64" y="61" textAnchor="middle">资金<tspan x="64" dy="16">构成</tspan></text>
        {/* 窄扇区仅在下方图例标值，避免百分比相互覆盖。 */}
        {slices.map(({ label, share, angle, percent }) => share >= Math.max(5, percent.length * 2.4) && (
          <text key={label} className="h5-funds-pie__percent" x={64 + 50 * Math.sin(angle)}
            y={64 - 50 * Math.cos(angle)} dy=".34em" textAnchor="middle"
            textLength={Math.min(23, percent.length * 7)} lengthAdjust="spacingAndGlyphs">{percent}</text>
        ))}
      </svg>}
    </div>
    <StatRow className={h5FinanceTotalsClass(...items.map(item => item.value))}
      items={slices.map(({ label, value, percent, color }, index) => ({
        label, amount: value, onClick: items[index].onClick, yuan: true,
        icon: showShares ? <>
          <svg className="h5-funds-pie__dot" viewBox="0 0 11 11" width="11" height="11" aria-hidden>
            <circle cx="5.5" cy="5.5" r="5.25" fill={color} />
          </svg>
          <span className="h5-funds-pie__share">{percent}</span>
        </> : undefined,
      }))} />
    {!showShares && <p className="muted">{matchesTotal ? "资金总额为零或含负数，仅展示金额" : "分项合计与资金总额不一致"}</p>}
  </div>;
}
