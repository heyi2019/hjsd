import { AMOUNT_COUNT_PLACEHOLDER, type AmountCountItem, type AmountCountSummaryStatus } from "@/finance/shared/AmountCountSummary";
import { MoneyText } from "@/shared/ui/MoneyText";
import { MetricArt } from "@/shared/ui/statistics/MetricArt";
import { H5CashflowTotals } from "../shared/H5CashflowTotals";
import "./H5StudioTotals.css";

export function H5StudioTotals({ status, items, net }: {
  status: AmountCountSummaryStatus;
  items: readonly AmountCountItem[];
  net: string;
}) {
  return <section className="h5-studio-totals">
    <H5CashflowTotals status={status} items={items} />
    <div className="h5-studio-net">
      <MetricArt illustration={["chart", "purple"]} /><span>净额</span>
      {status !== "ready" ? <span>{AMOUNT_COUNT_PLACEHOLDER[status]}</span> : net.startsWith("-")
        ? <span className="ui-money--expense">-<MoneyText value={net.slice(1)} yuan tone="expense" /></span>
        : <MoneyText value={net} yuan tone="auto" />}
    </div>
  </section>;
}
