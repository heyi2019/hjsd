import type { ComponentProps, ReactNode } from "react";
import { OrdersLedgerExpandedRow } from "./OrdersLedgerExpandedRow";
import { OrdersLedgerCard } from "./OrdersLedgerCard";
import { OrdersLedgerTable } from "./OrdersLedgerTable";
import "../../shared/BusinessLedger.css";
import "./OrdersLedgerPanel.css";

type CardProps = ComponentProps<typeof OrdersLedgerCard>;
type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof OrdersLedgerExpandedRow>;

export function OrdersLedgerPanel({ list, editor, columns, operatorUsername, onNavigate, createAction, mobileEditFooter }: {
  list: CardProps["list"] & TableProps["list"] & { load: DetailProps["load"] };
  editor: TableProps["editor"] & DetailProps["editor"];
  columns: TableProps["columns"];
  operatorUsername: DetailProps["operatorUsername"];
  onNavigate?: DetailProps["onNavigate"];
  createAction?: ReactNode;
  mobileEditFooter?: boolean;
}) {
  return (
    <section className="ui-stack orders-ledger-panel">
      <OrdersLedgerCard list={list} employees={editor.employees} createAction={createAction}>
        <OrdersLedgerTable list={list} editor={editor} columns={columns} renderExpandedRow={(order) => (
          <OrdersLedgerExpandedRow order={order} editor={editor} load={list.load} operatorUsername={operatorUsername} onNavigate={onNavigate}
            mobileEditFooter={mobileEditFooter && editor.expandedOrderIds.includes(String(order.id))} />
        )} />
      </OrdersLedgerCard>
    </section>
  );
}
