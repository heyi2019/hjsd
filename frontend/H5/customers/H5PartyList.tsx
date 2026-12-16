import { H5CardAmount, H5CardButton, H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import type { ReactNode } from "react";
import "./H5PartyList.css";

type Props<T> = H5CardListProps<T> & {
  name: (row: T) => ReactNode;
  number: (row: T) => ReactNode;
  status?: (row: T) => ReactNode;
  profit: (row: T) => string | null | undefined;
  profitLabel: string;
  emptyText: ReactNode;
  onOpen: (row: T) => void;
};

export function H5PartyList<T extends { id: number }>({
  name, number, status, profit, profitLabel, onOpen, ...list
}: Props<T>) {
  return <section className="h5-party-panel">
    <H5CardList {...list}>
      {row => {
        const code = number(row);
        return <H5CardButton key={row.id} className="h5-party-row" loading={list.loading} onOpen={() => onOpen(row)}
          heading={<strong>{name(row)}</strong>} status={status?.(row)}>
          <span className="h5-card-meta">
            {code && <span className="h5-card-number">{code}</span>}
            <H5CardAmount className="h5-party-row__profit" label={profitLabel} value={profit(row)} />
          </span>
        </H5CardButton>;
      }}
    </H5CardList>
  </section>;
}
