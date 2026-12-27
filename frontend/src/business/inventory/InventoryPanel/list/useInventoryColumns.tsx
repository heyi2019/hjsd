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

function inventoryCellValue(value: string | null | undefined) {
  return value ? value : <span className="inventory-empty-cell">-</span>;
}

export function useInventoryColumns(context: InventoryActionContext) {
  const { xl } = Grid.useBreakpoint();
  const { can } = useSession();
  const { gameLabel } = useGameReferences();
  const { arrange: arrangeColumns } = useListViewColumns("INVENTORY");
  const columns: ColumnsType<InventoryOrderRow> = [
    { title: "库存编号", key: "stock_no",
      shouldCellUpdate: (row, previous) => row.account.stock_no !== previous.account.stock_no, width: 86, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account.stock_no) },
    { title: "订单号", dataIndex: "order_no",
      shouldCellUpdate: (row, previous) => row.order_no !== previous.order_no, width: 80, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
    { title: "客户", key: "customers", width: 160, ellipsis: true, render: (_value, row) => row.customers?.length || row.counterparties?.length ? <OrderPartyLinks customers={row.customers} counterparties={row.counterparties} /> : "-" },
    { title: "入库时间", dataIndex: "inventory_entry_at",
      shouldCellUpdate: (row, previous) => row.inventory_entry_at !== previous.inventory_entry_at, width: 132, ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
    { title: "入库操作人", dataIndex: "inventory_operator",
      shouldCellUpdate: (row, previous) => row.inventory_operator !== previous.inventory_operator, width: 100, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
    {
      title: "成本",
      dataIndex: "cost_amount",
      shouldCellUpdate: (row, previous) => row.cost_amount !== previous.cost_amount,
      width: 90,
      align: "right",
      render: (v: string | null) => v == null ? "-" : <MoneyText value={v} />,
    },
    { title: "游戏/产品类型", key: "account_game_type", width: 80, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_type_label || (row.account_game_type ? gameLabel(row.account_game_type) : null)) },
    {
      title: "库龄",
      key: "inventory_age",
      width: 92,
      // 天数和可配置的预警档位均取服务端结果，不能按快捷筛选的固定天数推断。
      render: (_value, { account }) => account.inventory_age_days == null
        ? inventoryCellValue(null)
        : <span className="inventory-age" data-tone={account.inventory_age_level && INVENTORY_AGE_COLOR[account.inventory_age_level]}>
            {account.inventory_age_days}天
          </span>,
    },
    { title: "游戏账号/产品", key: "account_game_account",
      shouldCellUpdate: (row, previous) => row.account_game_account !== previous.account_game_account, width: 120, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_account) },
    { title: "业务模式", key: "business_mode", width: 80, ellipsis: true, render: (_v, row) => {
      const mode = row.business_mode ?? row.account_business_mode;
      return mode ? BUSINESS_MODE_LABEL[mode] ?? mode : inventoryCellValue(null);
    } },
    { title: "业务类型", dataIndex: "inventory_type",
      shouldCellUpdate: (row, previous) => row.inventory_type !== previous.inventory_type, width: 68, ellipsis: true, render: (v: string | null) => v ? BUSINESS_TYPE_LABEL[v] ?? v : inventoryCellValue(v) },
    { title: "状态", key: "status", dataIndex: "account_status", className: "inventory-status", width: 92,
      render: (_v: string | undefined, row) => <StatusTag status={row.account.status === "WAITING" ? "IN_STOCK" : "OUT_OF_STOCK"} optionSet="INVENTORY_STATUS" /> },
    {
      title: "操作",
      key: "actions",
      width: context.mobile || xl ? 420 : 226,
      render: (_value, row) => renderInventoryRowActions(row, context, can),
    },
  ];
  return arrangeColumns(context.mobile || canActOnInventory(can) ? columns : columns.filter(column => column.key !== "actions"));
}
