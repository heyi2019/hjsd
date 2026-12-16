import { Switch } from "antd";
import { useState, type ComponentProps, type ReactNode, type Ref } from "react";
import type { Order } from "../../../shared/api/types/orders";
import { OrdersLedgerExpandedRow } from "./OrdersLedgerExpandedRow";
import { OrdersLedgerCard } from "./OrdersLedgerCard";
import { OrdersLedgerTable } from "./OrdersLedgerTable";
import { H5OrdersLedger } from "@h5/business/orders/ledger/H5OrdersLedger";
import { columnKey } from "../../../shared/lib/listColumns";
import { StatusTag } from "../../../shared/ui/StatusTag";
import "./OrdersLedgerPanel.css";

type CardProps = ComponentProps<typeof OrdersLedgerCard>;
type TableProps = ComponentProps<typeof OrdersLedgerTable>;
type DetailProps = ComponentProps<typeof OrdersLedgerExpandedRow>;
type H5Props = ComponentProps<typeof H5OrdersLedger>;

export function OrdersLedgerPanel({ list, editor, columns, priorityColumns, operatorUsername, onNavigate, createAction, mobile, active }: {
  list: CardProps["list"] & TableProps["list"] & { load: DetailProps["load"] };
  editor: TableProps["editor"] & DetailProps["editor"] & H5Props["editor"] & { editorRegion?: Ref<HTMLDivElement> };
  columns: TableProps["columns"];
  priorityColumns?: TableProps["columns"];
  operatorUsername: DetailProps["operatorUsername"];
  onNavigate?: DetailProps["onNavigate"];
  createAction?: ReactNode;
  mobile: boolean;
  active: boolean;
}) {
  const [commonFirst, setCommonFirst] = useState(false);
  const headerActions = !mobile && priorityColumns ? <div className="ledger-header-actions">
    <label title="仅调整本次查看顺序，关闭后恢复已配置的列序和固定列">
      <Switch size="small" checked={commonFirst} onChange={setCommonFirst} aria-label="常用列优先" />
      常用列优先
    </label>
    {createAction}
  </div> : createAction;
  const visibleColumns = new Set(columns.filter(column => !column.hidden).map(columnKey));
  const renderDetail = (order: Order) => <OrdersLedgerExpandedRow order={order} editor={editor} load={list.load}
    operatorUsername={operatorUsername} onNavigate={onNavigate} h5EditFooter={mobile && active}
    showPartyFallback={!columns.some((column) => columnKey(column) === "customers")}
    desktopSummary={mobile ? undefined : {
      identifiers: visibleColumns.has("order_no") && order.order_no ? [{ label: "订单号", value: order.order_no }] : [],
      status: visibleColumns.has("status") && <span className="ledger-status">
        <StatusTag status={order.status} optionSet="ORDER_STATUS"
          color={order.status === "COMPLETED" ? "green" : order.status === "ACTIVE" ? "blue" : undefined} />
      </span>,
    }} />;
  const renderCard = (children: ReactNode) => (
    <OrdersLedgerCard mobile={mobile} list={list} employees={editor.employees} createAction={headerActions}>{children}</OrdersLedgerCard>
  );
  return (
    <section className="ui-stack orders-ledger-panel">
      {mobile
        ? <H5OrdersLedger list={list} editor={editor} columns={columns} renderDetail={renderDetail} renderCard={renderCard} />
        : renderCard(<OrdersLedgerTable list={list} editor={editor} columns={commonFirst && priorityColumns ? priorityColumns : columns}
          renderExpandedRow={order => editor.inlineEditId != null && editor.inlineEditId === order.account_id
            ? <div ref={editor.editorRegion}>{renderDetail(order)}</div> : renderDetail(order)} />)}
    </section>
  );
}
