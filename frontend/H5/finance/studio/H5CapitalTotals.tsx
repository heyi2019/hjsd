import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import type { AmountCountItem } from "@/finance/shared/AmountCountSummary";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { StatRow } from "@/shared/ui/statistics/StatCard";

export function H5CapitalTotals({ items, count }: { items: readonly AmountCountItem[]; count: number }) {
  return <StatRow className={h5FinanceTotalsClass(...items.map(item => item.amount ?? undefined))} items={[
    ...items.map(({ label, direction, amount }) => ({
      label, amount, yuan: true,
      icon: <FinanceMetricArt kind={direction === "income" ? "investment" : "withdrawal"} />,
    })),
    { label: "笔数", kind: "count", amount: count, icon: <FinanceMetricArt kind="voucher" /> },
  ]} />;
}
