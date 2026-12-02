import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import type { Order } from "../../../shared/api/types/orders";
import { DataTable } from "../../../shared/ui";
import type { useLedgerInlineEdit } from "./useLedgerInlineEdit";
import type { useLedgerList } from "./useLedgerList";

type LedgerTableList = Pick<ReturnType<typeof useLedgerList>,
  "orders" | "loadError" | "loading" | "page" | "pageSize" | "pageTotal" | "setPage" | "setPageSize"
>;
type LedgerTableEditor = Pick<ReturnType<typeof useLedgerInlineEdit>,
  "expandedOrderIds" | "handleLedgerExpand"
>;

export function OrdersLedgerTable({ list, editor, columns, renderExpandedRow }: {
  list: LedgerTableList;
  editor: LedgerTableEditor;
  columns: ColumnsType<Order>;
  renderExpandedRow: (order: Order) => ReactNode;
}) {
  const { orders, loading, page, pageSize, pageTotal, setPage, setPageSize } = list;
  const { expandedOrderIds, handleLedgerExpand } = editor;
  return (
    <DataTable
      columns={columns}
      rows={orders}
      loading={loading}
      page={page}
      pageSize={pageSize}
      total={pageTotal}
      controlledPaging
      emptyText={list.loadError ? "订单数据不可用，请点击重新加载" : "暂无业务订单"}
      pagination={list.loadError ? false : undefined}
      className="ui-datatable--expandable inventory-table orders-ledger"
      expandable={{
        expandedRowKeys: expandedOrderIds,
        expandRowByClick: true,
        onExpand: handleLedgerExpand,
        expandedRowRender: renderExpandedRow,
      }}
      onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
    />
  );
}
