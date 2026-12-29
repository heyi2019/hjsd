import { AMOUNT_COUNT_PLACEHOLDER, type AmountCountItem, type AmountCountSummaryStatus } from "@/finance/shared/AmountCountSummary";
import { MoneyText } from "@/shared/ui/MoneyText";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { H5CashflowTotals } from "../shared/H5CashflowTotals";
import "./H5StudioTotals.css";

export function H5StudioTotals({ status, items, net }: {
  status: AmountCountSummaryStatus;
  items: readonly AmountCountItem[];
  net: string;
}) {
  return <section className="h5-studio-totals">
    <H5CashflowTotals studio status={status} items={items} />
    <div className="h5-studio-net">
      <FinanceMetricArt kind="net" /><span>净额</span>
      {status !== "ready" ? <span>{AMOUNT_COUNT_PLACEHOLDER[status]}</span> : net.startsWith("-")
        ? <span className="ui-money--expense">-<MoneyText value={net.slice(1)} yuan tone="expense" /></span>
        : <MoneyText value={net} yuan tone="auto" />}
    </div>
  </section>;
}
