import { H5CardAmount, H5CardButton, H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import type { ReactNode } from "react";
import "./H5PartyList.css";

type Props<T> = H5CardListProps<T> & {
  name: (row: T) => ReactNode;
  number: (row: T) => ReactNode;
  numberInHeading?: boolean;
  status?: (row: T) => ReactNode;
  description?: (row: T) => ReactNode;
  rowAction?: (row: T) => ReactNode;
  followup?: (row: T) => ReactNode;
  budget?: (row: T) => string | null | undefined;
  hideMissingProfit?: boolean;
  profit?: (row: T) => string | null | undefined;
  profitLabel: string;
  emptyText: ReactNode;
  onOpen: (row: T) => void;
};

export function H5PartyList<T extends { id: number }>({
  name, number, numberInHeading, status, profit, profitLabel, description, followup, rowAction, budget, hideMissingProfit, onOpen, ...list
}: Props<T>) {
  return <section className="h5-party-panel">
    <H5CardList {...list}>
      {row => {
        const code = number(row);
        const badge = code && <span className="h5-card-number">{code}</span>;
        const target = description?.(row);
        const amount = budget?.(row);
        const profitAmount = profit?.(row);
        const action = rowAction?.(row);
        return <H5CardButton key={row.id} className="h5-party-row" loading={list.loading} onOpen={() => onOpen(row)}
          linkedLabel={action ? String(code || name(row)) : undefined}
          heading={<><strong>{name(row)}</strong>{numberInHeading && badge}</>} status={status?.(row)}>
          {target && <span className="h5-party-row__description">{target}</span>}
          <span className="h5-card-meta">
            {followup?.(row)}
            {action}
            {!numberInHeading && badge}
            {amount != null && <H5CardAmount label="预算" value={amount} />}
            {profit && (!hideMissingProfit || profitAmount != null) && <H5CardAmount className="h5-party-row__profit" label={profitLabel} value={profitAmount} />}
          </span>
        </H5CardButton>;
      }}
    </H5CardList>
  </section>;
}
