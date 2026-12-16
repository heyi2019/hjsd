import type { FinanceOverview } from "@/shared/api/types/finance";
import { HelpHint, MoneyText, StatRow } from "@/shared/ui";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import { H5FundsPie } from "./H5FundsPie";
import "./H5FundsOverview.css";

export function H5FundsCapital(props: { overview: FinanceOverview; items: { label: string; value: string }[] } | { failed: boolean }) {
  if ("failed" in props) return <section className="h5-funds-capital" aria-busy={!props.failed}>
    <span>资金总额</span> <strong>{props.failed ? "不可用" : "—"}</strong>
  </section>;
  const { overview, items } = props;
  return <section className="h5-funds-capital" aria-label="资金构成">
    <H5FundsPie total={overview.total_funds} asOf={overview.period.as_of} items={items} />
    <div className="h5-funds-inline">
      <span>在途成本<MoneyText value={overview.in_transit_cost} yuan /></span>
      <span>已扣重复押金<MoneyText value={overview.deposit_overlap} yuan /></span>
    </div>
  </section>;
}

export function H5FundsPeriod({ overview, items }: { overview: FinanceOverview; items: { label: string; amount: string }[] }) {
  const { period, open_count, open_difference } = overview;
  return <section aria-label="本期资金变化" className="h5-funds-period">
    <div className="h5-finance-heading">
      <h2>本期资金变化</h2>
      <HelpHint label="本期资金变化">统计至 {period.as_of}，本期流入和流出均不含内部划转。</HelpHint>
      <span>{period.start} 至 {period.end}</span>
    </div>
    <StatRow className={h5FinanceTotalsClass(...items.map(item => item.amount))}
      items={items.map(item => ({ ...item, yuan: true }))} />
    <div className="h5-funds-inline finance-period-transfers">
      <span>转入<MoneyText value={period.transfer_in} yuan /></span>
      <span>转出<MoneyText value={period.transfer_out} yuan /></span>
      <span>本期余额校准<MoneyText value={period.adjustment} yuan /></span>
    </div>
    <div className="h5-funds-open" data-pending={open_count > 0 || undefined}>
      <span>累计待核销对账差异</span>
      <strong>{open_count} 笔</strong>
      {open_count > 0 && <span>逐笔绝对值合计<MoneyText value={open_difference} yuan strong /></span>}
    </div>
  </section>;
}
