import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import type { ColumnsType } from "antd/es/table";
import { columnKey, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { Order } from "@/shared/api/types/orders";
import { formatDateTimeMinute, money } from "@/shared/lib/format";
import { StatusTag } from "@/shared/ui";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
import { hasLedgerPrimary, renderLedgerRowActions, type LedgerActionContext } from "../actions/OrdersLedgerRowActions";
import { inventoryTypeOfOrder } from "@/business/shared/inventory/inventory-logic";
import { ACCOUNT_STATUS_LABEL, BUSINESS_MODE_LABEL, BUSINESS_TYPE_LABEL } from "@/shared/lib/labels";
import { ALLOCATION_STATUS_LABEL, formatOrderAmount, getLedgerProfit } from "@/business/orders/helpers";
import { canActOnInventory, canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "@/shared/state/session";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { OrderPartyLink } from "./OrderPartyLink";
import { LedgerOrderStatus } from "./LedgerOrderStatus";

const LedgerActions = memo(function LedgerActions({ row, context, can, mobile }: {
  row: Order;
  context: LedgerActionContext;
  can: (permission: string) => boolean;
  mobile: boolean;
}) {
  return renderLedgerRowActions(row, context, can, mobile);
});

// 按钮只随行数据、权限和展示状态重绘，点击时始终使用最近一次提交的操作回调。
function useRowActions(context: LedgerActionContext) {
  const latest = useRef(context);
  useLayoutEffect(() => { latest.current = context; }, [context]);
  const { ledgerDetails } = context;
  return useMemo<LedgerActionContext>(() => ({
    ledgerDetails,
    editTriggerId: context.editTriggerId,
    loadLedgerDetail: (...args) => latest.current.loadLedgerDetail(...args),
    openLedgerEditor: (...args) => latest.current.openLedgerEditor(...args),
    openAllocations: (...args) => latest.current.openAllocations(...args),
    openRefund: (...args) => latest.current.openRefund(...args),
    openOrderProfile: (...args) => latest.current.openOrderProfile(...args),
    openOrderRebate: (...args) => latest.current.openOrderRebate(...args),
    openOrderSale: (...args) => latest.current.openOrderSale(...args),
    openOrderConsignment: (...args) => latest.current.openOrderConsignment(...args),
    openCancelTransaction: (...args) => latest.current.openCancelTransaction(...args),
    openOrderOffsale: (...args) => latest.current.openOrderOffsale(...args),
  }), [context.editTriggerId, ledgerDetails]);
}

/**
 * 库存与订单字段按台账配置显示；桌面表格、手机摘要和详情使用同一组可见列。
 * 弹窗动作由调用方传入，本模块负责列展示与点击转发。
 */
export function useLedgerColumns(actions: LedgerActionContext, reloadOrders: () => Promise<void>, orders: Order[], active: boolean) {
  const { can } = useSession();
  const { gameLabel } = useGameReferences();
  const mobile = useH5Viewport();
  const rowActions = useRowActions(actions);
  const { arrange: arrangeLedgerColumns } = useListViewColumns("LEDGER", active);
  return useMemo(() => {
    const ledgerColumns: ColumnsType<Order> = [
      { title: "订单号", dataIndex: "order_no",
        shouldCellUpdate: (row, previous) => row.order_no !== previous.order_no, width: "var(--col-w-80)", ellipsis: true },
      { title: "客户", key: "customers", width: "var(--ledger-parties-width, 156px)", className: "ledger-parties", render: (_value, row) => {
        const hasCustomers = Boolean(row.customers?.length);
        const hasCounterparties = Boolean(row.counterparties?.length);
        return <><OrderPartyLinks customers={row.customers} counterparties={row.counterparties} />{hasCustomers && !hasCounterparties && row.supplier_name && " · "}{!hasCounterparties && (row.supplier_name || (!hasCustomers && row.order_type === "TH" && row.supplier_linked !== false ? "-" : ""))}<OrderPartyLink order={row} onSaved={reloadOrders} /></>;
      } },
      { title: "游戏/产品类型", dataIndex: "account_game_type", width: "var(--ledger-game-width, 114px)", ellipsis: true, render: (v: string | null, row) => row.account_game_type_label || (v ? gameLabel(v) : "待关联") },
      { title: "入库时间", dataIndex: "inventory_entry_at",
        shouldCellUpdate: (row, previous) => row.inventory_entry_at !== previous.inventory_entry_at, width: "var(--ledger-time-width, 146px)", ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
      { title: "成本", dataIndex: "cost_amount",
        shouldCellUpdate: (row, previous) => row.cost_amount !== previous.cost_amount, width: "var(--col-w-90)", align: "right", ellipsis: true, render: (_v: string | null, order) => order.cost_amount != null ? `¥${money(order.cost_amount)}` : "-" },
      { title: "售出金额", dataIndex: "sale_amount",
        shouldCellUpdate: (row, previous) => row !== previous, width: "var(--col-w-90)", align: "right", ellipsis: true, render: (_v: string | null, order) => formatOrderAmount(order) },
      { title: "利润", dataIndex: "profit_base",
        shouldCellUpdate: (row, previous) => row !== previous, width: "var(--col-w-90)", align: "right", ellipsis: true, render: (_v, order) => {
        const profit = getLedgerProfit(order);
        return profit == null ? "-" : `¥${money(profit)}`;
      } },
      { title: "订单状态", dataIndex: "status",
        shouldCellUpdate: (row, previous) => row.status !== previous.status, width: "var(--col-w-80)", className: "ledger-status", align: "center", ellipsis: true, render: (v: string) => <LedgerOrderStatus status={v} /> },
      { title: "分润状态", dataIndex: "allocation_status",
        shouldCellUpdate: (row, previous) => row.allocation_status !== previous.allocation_status, width: "var(--col-w-80)", className: "ledger-status", align: "center", ellipsis: true, render: (_, order) => order.allocation_status ? <StatusTag status={order.allocation_status} label={ALLOCATION_STATUS_LABEL[order.allocation_status]} color={order.allocation_status === "allocated" ? "green" : "orange"} /> : "—" },
      {
        title: "操作",
        key: "actions",
        className: "ledger-actions-cell",
        align: "center",
        width: mobile ? 178 : actionColumnWidth(orders, order => [
          hasLedgerPrimary(order, can) && 88, 49,
        ], { gap: 4, padding: 4 }),
        ellipsis: true,
        render: (_, order) => <LedgerActions row={order} context={rowActions} can={can} mobile={mobile} />,
      },
      { title: "库存编号", dataIndex: "stock_no",
        shouldCellUpdate: (row, previous) => row.stock_no !== previous.stock_no, width: "var(--col-w-86)", ellipsis: true, render: (v: string | null) => v || "-" },
      { title: "入库操作人", dataIndex: "inventory_operator",
        shouldCellUpdate: (row, previous) => row.inventory_operator !== previous.inventory_operator || row.account_id !== previous.account_id || row.business_operator !== previous.business_operator,
        width: "var(--col-w-100)", ellipsis: true, render: (v: string | null, order) => v || (!order.account_id ? order.business_operator : null) || "待关联" },
      { title: "游戏账号/产品", dataIndex: "account_game_account",
        shouldCellUpdate: (row, previous) => row.account_game_account !== previous.account_game_account || row.account_id !== previous.account_id,
        width: "var(--col-w-120)", ellipsis: true, render: (v: string | null, row) => v || (row.account_id ? "待补资料" : "待关联") },
      { title: "业务模式", key: "business_mode",
        shouldCellUpdate: (row, previous) => (row.business_mode ?? row.account_business_mode) !== (previous.business_mode ?? previous.account_business_mode),
        width: "var(--col-w-80)", ellipsis: true, render: (_v, order) => {
        const mode = order.business_mode ?? order.account_business_mode;
        return mode ? BUSINESS_MODE_LABEL[mode] ?? mode : "-";
      } },
      { title: "业务类型", key: "inventory_type",
        shouldCellUpdate: (row, previous) => inventoryTypeOfOrder(row) !== inventoryTypeOfOrder(previous),
        width: "var(--col-w-70)", ellipsis: true, render: (_v, order) => {
        const inventoryType = inventoryTypeOfOrder(order);
        return inventoryType ? BUSINESS_TYPE_LABEL[inventoryType] ?? inventoryType : "-";
      } },
      { title: "出库时间", dataIndex: "outbound_at",
        shouldCellUpdate: (row, previous) => row.outbound_at !== previous.outbound_at, width: "var(--ledger-time-width, 146px)", ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
      { title: "售卖时间", dataIndex: "sale_at",
        shouldCellUpdate: (row, previous) => row.sale_at !== previous.sale_at, width: "var(--ledger-time-width, 146px)", ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
      { title: "售卖操作人", dataIndex: "sale_operator",
        shouldCellUpdate: (row, previous) => row.sale_operator !== previous.sale_operator, width: "var(--col-w-100)", ellipsis: true, render: (v: string | null) => v || "-" },
      { title: "运营操作人", dataIndex: "operation_operator",
        shouldCellUpdate: (row, previous) => row.operation_operator !== previous.operation_operator, width: "var(--col-w-100)", ellipsis: true, render: (v: string | null) => v || "-" },
      { title: "在手时间", key: "in_hand_time", width: "var(--col-w-120)", ellipsis: true, render: (_v, order) => order.in_hand_time ?? "-" },
      { title: "库存状态", dataIndex: "account_status",
        shouldCellUpdate: (row, previous) => row.account_status !== previous.account_status, width: "var(--col-w-80)", className: "ledger-status", align: "center", ellipsis: true, render: (v: string | null) => v ? <StatusTag status={v} label={ACCOUNT_STATUS_LABEL[v] ?? v} /> : "-" },
    ];
    const arranged = arrangeLedgerColumns(mobile || canActOnInventory(can) || canViewOrderAllocation(can) || (can("installment.cancel") && can("finance.order.event.post")) ? ledgerColumns : ledgerColumns.filter(column => column.key !== "actions"));
    const columns = import.meta.env.MODE === "guest" ? arranged.filter(column => columnKey(column) !== "allocation_status") : arranged;
    // 按已授权、已配置的可见列生成临时视图，不恢复隐藏列，不修改共享的排序或固定位置。
    const commonColumns = ledgerColumns.slice(0, ledgerColumns.findIndex(column => columnKey(column) === "actions") + 1);
    const rank = new Map(commonColumns.map((column, index) => [columnKey(column), index]));
    const priority = (column: ColumnsType<Order>[number]) => rank.get(columnKey(column)) ?? rank.size;
    const ordered = [...columns].sort((a, b) => priority(a) - priority(b));
    const priorityColumns = !mobile && ordered.some((column, index) => column !== columns[index])
      ? ordered.map((column) => column.fixed ? { ...column, fixed: undefined } : column)
      : undefined;
    return { columns, priorityColumns };
  }, [arrangeLedgerColumns, can, gameLabel, mobile, orders, reloadOrders, rowActions]);
}
