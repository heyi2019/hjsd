import { AMOUNT_COUNT_PLACEHOLDER, type AmountCountItem, type AmountCountSummaryStatus } from "@/finance/shared/AmountCountSummary";
import { StatRow } from "@/shared/ui/statistics/StatCard";
import { h5FinanceTotalsClass } from "./H5FinanceReport";

export function H5CashflowTotals({ status, items }: {
  status: AmountCountSummaryStatus;
  items: readonly AmountCountItem[];
}) {
  const ready = status === "ready";
  const unavailable = status === "unavailable" ? AMOUNT_COUNT_PLACEHOLDER.unavailable : null;
  return <StatRow className={h5FinanceTotalsClass(...items.map(({ amount }) => amount ?? undefined))}
    illustrations={[["wallet", "blue"], ["coins", "orange"]]}
    items={items.map(({ label, direction, amount }) => ({
      label, tone: direction, amount: ready ? amount : unavailable, yuan: ready,
    }))}
  />;
}
