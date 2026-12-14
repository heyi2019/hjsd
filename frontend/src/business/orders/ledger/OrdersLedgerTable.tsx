import type { ColumnsType } from "antd/es/table";
import { Button } from "antd";
import type { ReactNode } from "react";
import type { Order } from "../../../shared/api/types/orders";
import { DataTable } from "../../../shared/ui";
import type { useLedgerInlineEdit } from "./useLedgerInlineEdit";
import type { useLedgerList } from "./useLedgerList";

type LedgerTableList = Pick<ReturnType<typeof useLedgerList>,
  "orders" | "loadError" | "loading" | "page" | "pageSize" | "pageTotal" | "setPage" | "setPageSize"
  | "keyword" | "dateRange" | "orderStatusFilter" | "orderTypeFilter" | "businessModeFilter"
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
  const filtered = Boolean(list.mineOrders || list.keyword.trim() || list.dateRange || list.orderStatusFilter !== "all" || list.orderTypeFilter !== "all"
    || list.businessModeFilter !== "all" || list.gameTypeFilter !== "all" || list.allocationStatus !== "all"
    || list.inventoryStatusFilter !== "all" || list.inventoryOperatorIds.length || list.saleOperatorIds.length);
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
      emptyText={list.loadError ? "订单数据不可用，请点击重新加载" : filtered ? <div>
        <div>没有符合条件的订单，请调整搜索或筛选条件</div>
        <Button type="link" onClick={() => {
          list.setKeyword(""); list.setDateRange(null); list.setOrderStatusFilter("all"); list.setOrderTypeFilter("all");
          list.setBusinessModeFilter("all"); list.setGameTypeFilter("all"); list.setAllocationStatus("all");
          list.setInventoryStatusFilter("all"); list.setInventoryOperatorIds([]); list.setSaleOperatorIds([]); list.setMineOrders(false); setPage(1);
        }}>清空订单筛选条件</Button>
      </div> : "暂无业务订单"}
      pagination={list.loadError ? false : undefined}
      className="ui-datatable--expandable inventory-table orders-ledger"
      expandable={{
        columnWidth: 40,
        expandedRowKeys: expandedOrderIds,
        expandRowByClick: true,
        onExpand: handleLedgerExpand,
        expandedRowRender: renderExpandedRow,
      }}
      onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
    />
  );
}
