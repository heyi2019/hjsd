import { memo, useLayoutEffect, useMemo, useRef } from "react";
import { Grid } from "antd";
import { OrderPartyLinks } from "@/business/shared/order_detail/OrderPartyLinks";
import { type ColumnsType } from "antd/es/table";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { MoneyText, StatusTag } from "@/shared/ui";
import { canActOnInventory } from "@/shared/lib/inventory/inventoryPermissions";
import { INVENTORY_AGE_COLOR } from "@/business/shared/inventory/inventory-logic";
import { BUSINESS_MODE_LABEL, BUSINESS_TYPE_LABEL } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { InventoryOrderRow } from "../types";
import { useSession } from "@/shared/state/session";
import { renderInventoryRowActions, type InventoryActionContext } from "../actions/InventoryRowActions";
import { useGameReferences } from "@/shared/hooks/useGameReferences";

const InventoryActions = memo(function InventoryActions({ row, context, can }: {
  row: InventoryOrderRow;
  context: InventoryActionContext;
  can: (permission: string) => boolean;
}) {
  return renderInventoryRowActions(row, context, can);
});

// 按钮只随行数据、权限和展示状态重绘，点击时始终使用最近一次提交的操作回调。
function useRowActions(context: InventoryActionContext) {
  const latest = useRef(context);
  useLayoutEffect(() => { latest.current = context; }, [context]);
  const { executionDetails, editingAccount, mobile } = context;
  return useMemo<InventoryActionContext>(() => ({
    executionDetails,
    mobile, editingAccount,
    editTriggerId: context.editTriggerId,
    loadExecution: (...args) => latest.current.loadExecution(...args),
    setSaleTarget: (...args) => latest.current.setSaleTarget(...args),
    setConsignmentTarget: (...args) => latest.current.setConsignmentTarget(...args),
    setRebateTarget: (...args) => latest.current.setRebateTarget(...args),
    openCashflow: (...args) => latest.current.openCashflow(...args),
    openPlatformOffsale: (...args) => latest.current.openPlatformOffsale(...args),
    openEditor: (...args) => latest.current.openEditor(...args),
    handleInventoryAction: (...args) => latest.current.handleInventoryAction(...args),
  }), [context.editTriggerId, mobile, executionDetails, editingAccount]);
}

function inventoryCellValue(value: string | null | undefined) {
  return value ? value : <span className="inventory-empty-cell">-</span>;
}

export function useInventoryColumns(context: InventoryActionContext) {
  const { xl } = Grid.useBreakpoint();
  const { can } = useSession();
  const { gameLabel } = useGameReferences();
  const rowActions = useRowActions(context);
  const { arrange: arrangeColumns } = useListViewColumns("INVENTORY");
  const mobile = context.mobile;
  return useMemo(() => {
    const columns: ColumnsType<InventoryOrderRow> = [
      { title: "库存编号", key: "stock_no",
        shouldCellUpdate: (row, previous) => row.account.stock_no !== previous.account.stock_no, width: 112, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account.stock_no) },
      { title: "订单号", dataIndex: "order_no",
        shouldCellUpdate: (row, previous) => row.order_no !== previous.order_no, width: 116, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
      { title: "客户", key: "customers", width: 176, ellipsis: true, render: (_value, row) => row.customers?.length || row.counterparties?.length ? <OrderPartyLinks customers={row.customers} counterparties={row.counterparties} /> : "-" },
      { title: "入库时间", dataIndex: "inventory_entry_at",
        shouldCellUpdate: (row, previous) => row.inventory_entry_at !== previous.inventory_entry_at, width: 176, ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
      { title: "入库操作人", dataIndex: "inventory_operator",
        shouldCellUpdate: (row, previous) => row.inventory_operator !== previous.inventory_operator, width: 100, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
      {
        title: "成本",
        dataIndex: "cost_amount",
        shouldCellUpdate: (row, previous) => row.cost_amount !== previous.cost_amount,
        width: 152,
        align: "right",
        render: (v: string | null) => v == null ? "-" : <MoneyText value={v} />,
      },
      { title: "游戏/产品类型", key: "account_game_type", width: 176, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_type_label || (row.account_game_type ? gameLabel(row.account_game_type) : null)) },
      {
        title: "库龄",
        key: "inventory_age",
        shouldCellUpdate: (row, previous) => row.account.inventory_age_days !== previous.account.inventory_age_days
          || row.account.inventory_age_level !== previous.account.inventory_age_level,
        width: 104,
        // 天数和可配置的预警档位均取服务端结果，不能按快捷筛选的固定天数推断。
        render: (_value, { account }) => account.inventory_age_days == null
          ? inventoryCellValue(null)
          : <span className="inventory-age" data-tone={account.inventory_age_level && INVENTORY_AGE_COLOR[account.inventory_age_level]}>
              {account.inventory_age_days}天
            </span>,
      },
      { title: "游戏账号/产品", key: "account_game_account",
        shouldCellUpdate: (row, previous) => row.account_game_account !== previous.account_game_account, width: 200, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_account) },
      { title: "业务模式", key: "business_mode",
        shouldCellUpdate: (row, previous) => (row.business_mode ?? row.account_business_mode) !== (previous.business_mode ?? previous.account_business_mode),
        width: 104, ellipsis: true, render: (_v, row) => {
        const mode = row.business_mode ?? row.account_business_mode;
        return mode ? BUSINESS_MODE_LABEL[mode] ?? mode : inventoryCellValue(null);
      } },
      { title: "业务类型", dataIndex: "inventory_type",
        shouldCellUpdate: (row, previous) => row.inventory_type !== previous.inventory_type, width: 104, ellipsis: true, render: (v: string | null) => v ? BUSINESS_TYPE_LABEL[v] ?? v : inventoryCellValue(v) },
      { title: "状态", key: "status", dataIndex: "account_status", className: "inventory-status", width: 112,
        shouldCellUpdate: (row, previous) => row.account.status !== previous.account.status,
        render: (_v: string | undefined, row) => <StatusTag status={row.account.status === "WAITING" ? "IN_STOCK" : "OUT_OF_STOCK"} optionSet="INVENTORY_STATUS" /> },
      {
        title: "操作",
        key: "actions",
        width: mobile || xl ? 420 : 226,
        render: (_value, row) => <InventoryActions row={row} context={rowActions} can={can} />,
      },
    ];
    return arrangeColumns(mobile || canActOnInventory(can) ? columns : columns.filter(column => column.key !== "actions"));
  }, [arrangeColumns, can, gameLabel, mobile, rowActions, xl]);
}
