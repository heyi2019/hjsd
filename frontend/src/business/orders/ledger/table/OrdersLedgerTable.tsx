import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import type { Order } from "@/shared/api/types/orders";
import { DataTable } from "@/shared/ui";
import type { useLedgerInlineEdit } from "../actions/useLedgerInlineEdit";
import type { useLedgerList } from "../query/useLedgerList";

type LedgerTableList = Pick<ReturnType<typeof useLedgerList>,
  "orders" | "loadError" | "loading" | "page" | "pageSize" | "pageTotal" | "setPage" | "setPageSize"
  | "keyword" | "dateRange" | "singleDateLabel" | "orderStatusFilter" | "orderTypeFilter" | "businessModeFilter"
  | "gameTypeFilter" | "allocationStatus" | "inventoryStatusFilter" | "inventoryOperatorIds" | "saleOperatorIds"
  | "setKeyword" | "setDateRange" | "setOrderStatusFilter" | "setOrderTypeFilter" | "setBusinessModeFilter"
  | "setGameTypeFilter" | "setAllocationStatus" | "setInventoryStatusFilter" | "setInventoryOperatorIds" | "setSaleOperatorIds" | "mineOrders" | "setMineOrders"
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
      scroll={columns.every((column) => column.width) ? { x: "100%" } : undefined}
      rows={orders}
      loading={loading}
      page={page}
      pageSize={pageSize}
      total={pageTotal}
      controlledPaging
      loadFailed={Boolean(list.loadError)}
      emptyText={<OrdersLedgerEmpty list={list} />}
      pagination={list.loadError ? false : undefined}
      className="inventory-table orders-ledger"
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

export function OrdersLedgerEmpty({ list, mobile = false }: { list: LedgerTableList; mobile?: boolean }) {
  const filtered = Boolean(list.mineOrders || list.keyword.trim() || list.dateRange || list.singleDateLabel || list.orderStatusFilter !== "all" || list.orderTypeFilter !== "all"
    || list.businessModeFilter !== "all" || list.gameTypeFilter !== "all" || list.allocationStatus !== "all"
    || list.inventoryStatusFilter !== "all" || list.inventoryOperatorIds.length || list.saleOperatorIds.length);
  return filtered ? <FilteredListEmpty
    shortHint={mobile} subject="订单" clearLabel="清空订单筛选条件" onClear={() => {
      list.setKeyword(""); list.setDateRange(null); list.setOrderStatusFilter("all"); list.setOrderTypeFilter("all");
      list.setBusinessModeFilter("all"); list.setGameTypeFilter("all"); list.setAllocationStatus("all");
      list.setInventoryStatusFilter("all"); list.setInventoryOperatorIds([]); list.setSaleOperatorIds([]); list.setMineOrders(false); list.setPage(1);
    }} /> : "暂无业务订单";
}
