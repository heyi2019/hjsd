import { h5FinanceTotalsClass } from "@h5/finance/shared/H5FinanceReport";
import { AMOUNT_COUNT_PLACEHOLDER, AmountCountSummary, type AmountCountItem, type AmountCountSummaryStatus } from "@/finance/shared/AmountCountSummary";
import { MoneyText } from "@/shared/ui/MoneyText";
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
    return <StatRow className={h5FinanceTotalsClass(...items.map(({ amount }) => amount ?? undefined))}
      illustrations={[["wallet", "blue"], ["coins", "orange"], ["chart", "purple"]]}
      items={[
        ...items.map(({ label, direction, amount }) => ({
          label, tone: direction, amount: ready ? amount : unavailableAmount, yuan: ready,
        })),
        ...(netAmount !== undefined ? [{ label: "净额", amount: ready ? netAmount : unavailableAmount, yuan: ready, tone: "auto" as const }] : []),
      ]}
    />;
  }

  return <AmountCountSummary status={status} items={items}
    details={[
      ...(netAmount !== undefined ? [{ label: "净额", value: <MoneyText value={netAmount} /> }] : []),
      { label: total.label, value: total.count },
    ]}
  />;
}
