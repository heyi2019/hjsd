import { CompositionIcon } from "@/finance/overview/FundsOverviewArt";
import { ChartLegendMarker } from "@/shared/ui/charts/ChartLegend";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useId, type ReactNode } from "react";
import { fundsComposition } from "@/finance/overview/fundsComposition";
import { MoneyText, StatRow } from "@/shared/ui";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import { H5FundsWallet } from "./H5FundsWallet";
import "./H5FundsPie.css";

const colors = ["var(--funds-available)", "var(--funds-inventory)", "var(--funds-deposit)", "var(--funds-installment)"];

/** 环图按比例绘制弧长，占比统一显示在图例。分项金额与资金总额直接取自服务端。 */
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
  }));
  return <div className="h5-funds-pie">
    <div className={`h5-funds-pie__top ${h5FinanceTotalsClass(total) ?? ""}`}>
      <div>
        <div className="h5-funds-pie__title">
          <H5FundsWallet total /><HelpHint label="资金构成" text="资金总额">{help}</HelpHint>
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
      </svg>}
    </div>
    <StatRow className={h5FinanceTotalsClass(...items.map(item => item.value))}
      items={slices.map(({ label, value, percent, color }, index) => ({
        label, labelIcon: <CompositionIcon index={index} />, amount: value, onClick: items[index].onClick, yuan: true,
        icon: showShares ? <>
          <ChartLegendMarker className="h5-funds-pie__dot" size={11} color={color} />
          <span className="h5-funds-pie__share">{percent}</span>
        </> : undefined,
      }))} />
    {!showShares && <p className="muted">{matchesTotal ? "资金总额为零或含负数，仅展示金额" : "分项合计与资金总额不一致"}</p>}
  </div>;
}
