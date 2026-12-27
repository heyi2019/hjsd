import type { ReactNode } from "react";
import { MoneyText } from "@/shared/ui/MoneyText";
import "./AmountCountSummary.css";

export type AmountCountItem = {
  direction: "income" | "expense";
  label: string;
  amount?: string | null;
  count?: number | null;
  countLabel?: string;
};

export type AmountCountSummaryStatus = "loading" | "unavailable" | "ready";

export const AMOUNT_COUNT_PLACEHOLDER = {
  loading: "-",
  unavailable: "不可用",
} as const;

function formatCount(count: AmountCountItem["count"]) {
  return `${count != null && Number.isSafeInteger(count) && count >= 0 ? count : "—"} 笔`;
}

export function AmountCountSummary({ items, status, separateCounts = false, extraCards, yuan }: {
  items: readonly AmountCountItem[];
  status: AmountCountSummaryStatus;
  separateCounts?: boolean;
  yuan?: boolean;
  extraCards?: readonly { label: string; value: ReactNode }[];
}) {
  const ready = status === "ready";
  const placeholder = status === "loading" ? AMOUNT_COUNT_PLACEHOLDER.loading : AMOUNT_COUNT_PLACEHOLDER.unavailable;
  const visibleItems = ready ? items : items.map((item) => ({ ...item, amount: null, count: null }));
  return <div className="ui-amount-count-summary" aria-busy={status === "loading"}>
    {separateCounts ? <div className="ui-amount-count-summary__separate">
      {visibleItems.map(({ direction, label, countLabel, count }) => (
        <div className="ui-amount-count-summary__metric" data-direction={direction} key={`count-${direction}`}>
          <span>{countLabel ?? label}</span><strong>{formatCount(count)}</strong>
        </div>
      ))}
      {visibleItems.map(({ direction, label, amount }) => (
        <div className="ui-amount-count-summary__metric" data-direction={direction} key={`amount-${direction}`}>
          <span>{label}</span><MoneyText value={amount} yuan={yuan} emptyText={placeholder} />
        </div>
      ))}
    </div> : <div className="ui-amount-count-summary__cards">
      {visibleItems.map(({ direction, label, amount, count }) => (
        <div className="ui-amount-count-summary__card" data-direction={direction} key={direction}>
          <span className="ui-amount-count-summary__label">{label}</span>
          <div className="ui-amount-count-summary__amount">
            {amount == null ? <span className="ui-amount-count-summary__unavailable">{placeholder}</span> : <MoneyText value={amount} yuan={yuan} />}
          </div>
          <span className="ui-amount-count-summary__count">{formatCount(count)}</span>
        </div>
      ))}
      {extraCards?.map(({ label, value }) => (
        <div className="ui-amount-count-summary__card" key={label}>
          <span className="ui-amount-count-summary__label">{label}</span>
          <div className="ui-amount-count-summary__amount">
            {ready ? value : <span className="ui-amount-count-summary__unavailable">{placeholder}</span>}
          </div>
        </div>
      ))}
    </div>}
  </div>;
}
