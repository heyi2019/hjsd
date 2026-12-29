import { StatRow } from "@/shared/ui/statistics/StatCard";
import { AMOUNT_COUNT_PLACEHOLDER, type AmountCountItem, type AmountCountSummaryStatus } from "./AmountCountSummary";
import { FinanceMetricArt, type FinanceMetric } from "@/shared/ui/statistics/FinanceMetricArt";
import "./FinanceTotals.css";

const metrics = {
  studio: { income: "studioIn", expense: "studioOut", count: "studioCount" },
  cashflow: { income: "flowIn", expense: "flowOut", count: "ledger" },
  capital: { income: "investment", expense: "withdrawal", count: "voucher" },
} as const satisfies Record<string, Record<"income" | "expense" | "count", FinanceMetric>>;

export function FinanceTotals({ scope, status, items, net, count, limited }: {
  scope: keyof typeof metrics;
  status: AmountCountSummaryStatus;
  items: readonly AmountCountItem[];
  net?: string;
  count: number;
  limited?: boolean;
}) {
  const placeholder = status === "ready" ? null : AMOUNT_COUNT_PLACEHOLDER[status];
  const art = metrics[scope];
  return <div className="ui-amount-count-summary" aria-busy={status === "loading"}>
    <StatRow className={limited ? "finance-totals finance-totals--limited" : "finance-totals"}
      items={[
        ...items.map(({ label, direction, amount, count: transactions }) => ({
          label, amount: placeholder ?? amount, icon: <FinanceMetricArt kind={art[direction]} />,
          hint: `${!placeholder && transactions != null && Number.isSafeInteger(transactions) && transactions >= 0 ? transactions : "—"} 笔`,
          hintPersistent: true,
        })),
        ...(scope === "studio" ? [{ label: "净额", amount: placeholder ?? net, icon: <FinanceMetricArt kind="net" /> }] : []),
        { label: "笔数", amount: placeholder ?? count, kind: "count", icon: <FinanceMetricArt kind={art.count} /> },
      ]}
    />
  </div>;
}
