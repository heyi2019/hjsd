import type { ComponentProps, ReactNode } from "react";
import type { Order } from "../../../shared/api/types/orders";
import { OrdersLedgerExpandedRow } from "./OrdersLedgerExpandedRow";
import { OrdersLedgerCard } from "./OrdersLedgerCard";
import { OrdersLedgerTable } from "./OrdersLedgerTable";
import { H5OrdersLedger } from "@h5/business/orders/ledger/H5OrdersLedger";
import { columnKey } from "../../../shared/lib/listColumns";
import "../../shared/BusinessLedger.css";
import "./OrdersLedgerPanel.css";

type CardProps = ComponentProps<typeof OrdersLedgerCard>;
type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof OrdersLedgerExpandedRow>;
type H5Props = ComponentProps<typeof H5OrdersLedger>;

export function OrdersLedgerPanel({ list, editor, columns, operatorUsername, onNavigate, createAction, mobile, active }: {
  list: CardProps["list"] & TableProps["list"] & { load: DetailProps["load"] };
  editor: TableProps["editor"] & DetailProps["editor"] & H5Props["editor"];
  columns: TableProps["columns"];
  operatorUsername: DetailProps["operatorUsername"];
  onNavigate?: DetailProps["onNavigate"];
  createAction?: ReactNode;
  mobile: boolean;
  active: boolean;
}) {
  const renderDetail = (order: Order) => <OrdersLedgerExpandedRow order={order} editor={editor} load={list.load}
    operatorUsername={operatorUsername} onNavigate={onNavigate} h5EditFooter={mobile && active}
    showPartyFallback={!columns.some((column) => columnKey(column) === "customers")} />;
  const renderCard = (children: ReactNode) => (
    <OrdersLedgerCard list={list} employees={editor.employees} createAction={createAction}>{children}</OrdersLedgerCard>
  );
  return (
    <section className="ui-stack orders-ledger-panel">
      {mobile
        ? <H5OrdersLedger list={list} editor={editor} columns={columns} renderDetail={renderDetail} renderCard={renderCard} />
        : renderCard(<OrdersLedgerTable list={list} editor={editor} columns={columns} renderExpandedRow={renderDetail} />)}
    </section>
  );
}
