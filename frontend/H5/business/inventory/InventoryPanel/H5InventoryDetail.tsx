import { fieldsOf } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { H5AccountSummary, inventorySummaryKeys } from "@h5/business/shared/order_detail/H5AccountSummary";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useH5Back } from "@h5/shared/ui/useH5Back";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import { useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";
import { H5LedgerSummary, renderLedgerActions } from "@h5/business/shared/order_detail/H5LedgerSummary";
import { mergeInventoryAccount, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";
import { inventoryIdentifierValues } from "@/business/shared/inventory/inventoryIdentifiers";

function resolveInventoryRow(orderId: number, accountId: number, listedRow?: InventoryOrderRow, execution?: AccountExecutionDetail) {
  if (!execution) return listedRow;
  const { account } = execution;
  const order = execution.orders.find((item) => item.order_id === orderId);
  // 直达的订单可能不在当前分页，或已退出库存。沿用库存台账的在库及进行中口径。
  if (account.id !== accountId || account.inventory_status !== "IN_STOCK" || account.status !== "WAITING"
    || !order || (order.status !== "ACTIVE" && order.status !== "INSTALLMENT")) return undefined;
  return mergeInventoryAccount(listedRow ?? {
    id: orderId, order_no: order.order_no, order_type: order.order_type, trade_date: order.trade_date,
    status: order.status, extra_values: order.extra_values,
  }, account);
}

export type H5InventoryDetailList = Pick<InventoryController["list"],
  "rows" | "listError" | "listLoading" | "displayColumns" | "setError" | "load" | "error"
>;
export type H5InventoryDetailState = Pick<InventoryController["detail"],
  "orderExecutionDetails" | "orderExecutionLoading" | "loadOrderExecution" | "inlineEditId"
>;

export function H5InventoryDetail({ orderId, accountId, list, detail, renderDetail, onLeave, opening }: {
  opening?: { current: string | null };
  orderId: number;
  accountId: number;
  list: H5InventoryDetailList;
  detail: H5InventoryDetailState;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeave: (row: InventoryOrderRow) => void;
}) {
  const location = useLocation();
  const parent = useH5ListParent("/business/inventory");
  const back = useH5Back(parent);
  const valid = Number.isSafeInteger(orderId) && orderId > 0 && Number.isSafeInteger(accountId) && accountId > 0;
  const listedRow = list.rows.find((item) => item.id === orderId && item.account.id === accountId);
  const execution = detail.orderExecutionDetails[orderId];
  const row = resolveInventoryRow(orderId, accountId, listedRow, execution);
  const hadListedRow = useRef(false);
  const latest = useRef({ detail, row, listedRow, onLeave });
  latest.current = { detail, row, listedRow, onLeave };
  useEffect(() => {
    const fromList = opening?.current === location.pathname;
    if (opening) opening.current = null;
    if (valid && !fromList) {
      const { detail, listedRow } = latest.current;
      // 重进时保留同一绑定的已读资料，同时重新核对库存和订单状态。
      const cached = detail.orderExecutionDetails[orderId]?.account.id === accountId;
      void detail.loadOrderExecution(orderId, accountId, !listedRow || cached);
    }
    return () => {
      if (latest.current.row) latest.current.onLeave(latest.current.row);
    };
  }, [orderId, accountId, valid]);

  useEffect(() => {
    if (listedRow) hadListedRow.current = true;
    else if (hadListedRow.current && !list.listError && !list.listLoading) {
      hadListedRow.current = false;
      // HashRouter 尚未渲染新页面时，旧库存刷新不能覆盖已发生的跳转。
      // 游客版使用内存路由，地址栏不会跟随页面变化。
      if (import.meta.env.MODE !== "guest" && window.location.hash !== `#${location.pathname}${location.search}${location.hash}`) return;
      back();
    }
  }, [listedRow, list.listLoading, list.listError, location, back]);

  const columns = list.displayColumns;
  const retry = () => {
    list.setError(null);
    if (valid) void detail.loadOrderExecution(orderId, accountId, true);
    if (list.listError) void list.load();
  };
  return (
    <H5DetailPage inlineHeading className="inventory-h5-detail h5-order-detail h5-detail-flow" title={detail.inlineEditId === accountId ? "编辑库存" : "库存详情"}
      parent={parent} parentLabel="库存列表" action={renderLedgerActions(columns, row)}
      loading={valid && !row && !list.error && (!execution || !!detail.orderExecutionLoading[orderId])}
      error={list.error} onRetry={retry} emptyText="未找到这条库存">
      {row && <>
        <H5AccountSummary sold={false} order={row}
          operator={execution?.orders.find(item => item.order_id === orderId)?.operator} number={row.order_no} cost={row.cost_amount} visible={new Set(fieldsOf(columns).map(columnKey))} />
        <H5LedgerSummary splitTime columns={columns} row={row} exclude={[...inventorySummaryKeys, "account_game_type", "account_game_account"]}
          copyValues={inventoryIdentifierValues(row.account.stock_no, row.order_no)} />
        {renderDetail(row)}
      </>}
    </H5DetailPage>
  );
}
