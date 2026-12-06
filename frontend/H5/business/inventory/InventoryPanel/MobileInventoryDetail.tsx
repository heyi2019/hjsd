import { Spin } from "antd";
import type { ColumnType } from "antd/es/table";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { columnKey } from "@/shared/lib/listColumns";
import { ErrorBanner } from "@/shared/ui";
import { MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import { mergeInventoryAccount, type InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { InventoryController } from "@/business/inventory/InventoryPanel/useInventoryController";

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

export type MobileInventoryDetailList = Pick<InventoryController["list"],
  "rows" | "listError" | "listLoading" | "displayColumns" | "setError" | "load" | "error"
>;
export type MobileInventoryDetailState = Pick<InventoryController["detail"],
  "orderExecutionDetails" | "orderExecutionLoading" | "loadOrderExecution"
>;

export function MobileInventoryDetail({ orderId, accountId, list, detail, renderDetail, onLeave }: {
  orderId: number;
  accountId: number;
  list: MobileInventoryDetailList;
  detail: MobileInventoryDetailState;
  renderDetail: (row: InventoryOrderRow) => ReactNode;
  onLeave: (row: InventoryOrderRow) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const parent = location.state?.mobileParent ?? `/business/inventory${location.search}`;
  const valid = Number.isSafeInteger(orderId) && orderId > 0 && Number.isSafeInteger(accountId) && accountId > 0;
  const listedRow = list.rows.find((item) => item.id === orderId && item.account.id === accountId);
  const row = resolveInventoryRow(orderId, accountId, listedRow, detail.orderExecutionDetails[orderId]);
  const hadListedRow = useRef(false);
  const latest = useRef({ detail, row, listedRow, onLeave });
  latest.current = { detail, row, listedRow, onLeave };
  useEffect(() => {
    if (valid) void latest.current.detail.loadOrderExecution(orderId, accountId, !latest.current.listedRow);
    return () => {
      if (latest.current.row) latest.current.onLeave(latest.current.row);
    };
  }, [orderId, accountId, valid]);

  useEffect(() => {
    if (listedRow) hadListedRow.current = true;
    else if (hadListedRow.current && !list.listError && !list.listLoading) {
      if (location.state?.mobileParent) navigate(-1);
      else navigate(parent, { replace: true });
    }
  }, [listedRow, list.listLoading, list.listError, location.state, navigate, parent]);

  const columns: ColumnType<InventoryOrderRow>[] = list.displayColumns;
  const actionColumn = columns.find((column) => columnKey(column) === "actions");
  const actions = row && actionColumn?.render?.(undefined, row, 0);
  const retry = () => {
    list.setError(null);
    if (valid) void detail.loadOrderExecution(orderId, accountId, true);
    if (list.listError) void list.load();
  };
  return (
    <section className="inventory-mobile-detail mobile-drilldown-page mobile-order-detail">
      <MobilePageHeader title="库存详情" parent={parent} parentLabel="库存列表" action={actions as ReactNode} />
      <ErrorBanner error={list.error} onRetry={retry} />
      {row ? <>
        <dl className="inventory-mobile-detail__summary">
          {columns.map((column) => {
            const key = columnKey(column);
            if (["actions", "account_game_type", "account_game_account"].includes(key)) return null;
            const value = row[key as keyof InventoryOrderRow];
            const content = column.render?.(value, row, 0) ?? String(value ?? "—");
            return <div key={key}><dt>{column.title as string}</dt><dd>{content as ReactNode}</dd></div>;
          })}
        </dl>
        {renderDetail(row)}
      </> : detail.orderExecutionLoading[orderId] ? <Spin aria-label="正在加载库存详情" /> : !list.error && <p role="status">未找到这条库存</p>}
    </section>
  );
}
