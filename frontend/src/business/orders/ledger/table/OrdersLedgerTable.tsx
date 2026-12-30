import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import type { ColumnsType } from "antd/es/table";
import { useNavigationHandler } from "@/shared/hooks/useNavigationHandler";
import { useMemo, type ReactNode } from "react";
import type { Order } from "@/shared/api/types/orders";
import { DataTable } from "@/shared/ui";
import type { useLedgerInlineEdit } from "../actions/useLedgerInlineEdit";
import type { useLedgerList } from "../query/useLedgerList";

const fullWidth = { x: "100%" };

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
  const onExpand = useNavigationHandler(handleLedgerExpand);
  const onPageChange = useNavigationHandler((nextPage: number, nextSize: number) => {
    setPage(nextPage);
    setPageSize(nextSize);
  });
  // 已收起时只需保留展开入口。展开后使用当前详情、编辑及权限状态。
  const collapsed = useMemo(() => ({
    expandedRowKeys: [],
    expandRowByClick: true,
    onExpand,
    expandedRowRender: () => null,
  }), [onExpand]);
  return (
    <DataTable
      deferInitialHeader
      columns={columns}
      scroll={columns.every((column) => column.width) ? fullWidth : undefined}
      rows={orders}
      loading={loading}
      page={page}
      pageSize={pageSize}
      total={pageTotal}
      controlledPaging
      loadFailed={Boolean(list.loadError)}
      emptyText={orders.length ? undefined : <OrdersLedgerEmpty list={list} />}
      pagination={list.loadError ? false : undefined}
      className="inventory-table orders-ledger"
      expandable={expandedOrderIds.length ? {
        expandedRowKeys: expandedOrderIds,
        expandRowByClick: true,
        onExpand,
        expandedRowRender: renderExpandedRow,
      } : collapsed}
      onPageChange={onPageChange}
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
