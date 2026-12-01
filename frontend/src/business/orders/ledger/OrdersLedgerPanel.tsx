import { Card } from "antd";
import type { ComponentProps, ReactNode } from "react";
import { OrdersLedgerExpandedRow } from "./OrdersLedgerExpandedRow";
import { OrdersLedgerFilters } from "./OrdersLedgerFilters";
import { OrdersLedgerTable } from "./OrdersLedgerTable";
import "../../shared/BusinessLedger.css";
import "./OrdersLedgerPanel.css";

type FiltersProps = ComponentProps<typeof OrdersLedgerFilters>;
type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof OrdersLedgerExpandedRow>;

export function OrdersLedgerPanel({ list, editor, columns, operatorUsername, onNavigate, createAction }: {
  list: FiltersProps["list"] & TableProps["list"] & { load: DetailProps["load"] };
  editor: TableProps["editor"] & DetailProps["editor"];
  columns: TableProps["columns"];
  operatorUsername: DetailProps["operatorUsername"];
  onNavigate?: DetailProps["onNavigate"];
  createAction?: ReactNode;
}) {
  return (
    <section className="ui-stack orders-ledger-panel">
      <Card className="glass orders-ledger-card" title="订单台账" extra={createAction}>
        <OrdersLedgerFilters list={list} employees={editor.employees} />
        <OrdersLedgerTable list={list} editor={editor} columns={columns} renderExpandedRow={(order) => (
          <OrdersLedgerExpandedRow order={order} editor={editor} load={list.load} operatorUsername={operatorUsername} onNavigate={onNavigate} />
        )} />
      </Card>
    </section>
  );
}
