import { h5FinanceTotalsClass } from "@h5/finance/shared/H5FinanceReport";
import { AMOUNT_COUNT_PLACEHOLDER, AmountCountSummary, type AmountCountItem, type AmountCountSummaryStatus } from "@/finance/shared/AmountCountSummary";
import { MoneyText } from "@/shared/ui/MoneyText";
import { MetricArt } from "@/shared/ui/MetricArt";
import { StatRow } from "@/shared/ui/StatCard";

export function CashflowListSummary({ mobile, status, items, total, netAmount }: {
  mobile: boolean;
  status: AmountCountSummaryStatus;
  items: readonly AmountCountItem[];
  total: { label: string; count: number };
  netAmount?: string;
}) {
  if (mobile) {
    const ready = status === "ready";
    const unavailableAmount = status === "unavailable" ? AMOUNT_COUNT_PLACEHOLDER.unavailable : null;
    const totals = <StatRow className={h5FinanceTotalsClass(...items.map(({ amount }) => amount ?? undefined))}
      illustrations={[["wallet", "blue"], ["coins", "orange"]]}
      items={items.map(({ label, direction, amount }) => ({
        label, tone: direction, amount: ready ? amount : unavailableAmount, yuan: ready,
      }))}
    />;
    if (netAmount === undefined) return totals;
    return <section className="h5-studio-totals">
      {totals}
      <div className="h5-studio-net">
        <MetricArt illustration={["chart", "purple"]} /><span>净额</span>
        {!ready ? <span>{unavailableAmount ?? "-"}</span> : netAmount.startsWith("-")
          ? <span className="ui-money--expense">-<MoneyText value={netAmount.slice(1)} yuan tone="expense" /></span>
          : <MoneyText value={netAmount} yuan tone="auto" />}
      </div>
    </section>;
  }

  return <AmountCountSummary status={status} items={items}
    details={[
      ...(netAmount !== undefined ? [{ label: "净额", value: <MoneyText value={netAmount} /> }] : []),
      { label: total.label, value: total.count },
    ]}
  />;
}
