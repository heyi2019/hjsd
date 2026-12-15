import { H5CardButton, H5CardList, type H5CardListProps } from "@h5/shared/ui/H5CardList";
import type { ReactNode } from "react";
import { MoneyText, StatusTag } from "@/shared/ui";
import "./H5PartyList.css";

type Props<T> = H5CardListProps<T> & {
  name: (row: T) => ReactNode;
  number: (row: T) => ReactNode;
  statusSet: string;
  showStatus?: boolean;
  profit: (row: T) => string | null | undefined;
  profitLabel: string;
  emptyText: ReactNode;
  onOpen: (row: T) => void;
};

export function H5PartyList<T extends { id: number; status: string }>({
  name, number, statusSet, showStatus = true, profit, profitLabel, onOpen, ...list
}: Props<T>) {
  return <H5CardList {...list} className="h5-party-list">
    {row => {
      const amount = profit(row);
      return <H5CardButton key={row.id} className="h5-party-row" loading={list.loading} onOpen={() => onOpen(row)}>
        <strong>{name(row)}</strong>{showStatus && <StatusTag status={row.status} optionSet={statusSet} />}
        <span className="h5-party-row__number">{number(row)}</span>
        <span className="h5-party-row__profit">{profitLabel} {amount == null ? "—" : <MoneyText value={amount} />}</span>
      </H5CardButton>;
    }}
  </H5CardList>;
}
