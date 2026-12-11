import { OrderPartyLinks } from "../../shared/order_detail/OrderPartyLinks";
import { type ColumnsType } from "antd/es/table";
import { formatDateTimeMinute } from "../../../shared/lib/format";
import { MoneyText, StatusTag } from "../../../shared/ui";
import { INVENTORY_AGE_COLOR } from "../../shared/inventory/inventory-logic";
import { BUSINESS_MODE_LABEL, BUSINESS_TYPE_LABEL } from "../../../shared/lib/labels";
import { useListViewColumns } from "../../../shared/lib/listColumns";
import { inventoryCellValue } from "./helpers";
import type { InventoryOrderRow } from "./types";
import { useSession } from "../../../shared/state/session";
import { renderInventoryRowActions, type InventoryActionContext } from "./InventoryRowActions";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";

export function useInventoryColumns(context: InventoryActionContext) {
  const { can } = useSession();
  const { gameLabel } = useGameReferences();
  const { arrange: arrangeColumns } = useListViewColumns("INVENTORY");
  const columns: ColumnsType<InventoryOrderRow> = [
    { title: "库存编号", key: "stock_no", width: 86, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account.stock_no) },
    { title: "订单号", dataIndex: "order_no", width: 80, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
    { title: "客户", key: "customers", width: 180, ellipsis: true, render: (_value, row) => row.customers?.length || row.counterparties?.length ? <OrderPartyLinks customers={row.customers} counterparties={row.counterparties} /> : "-" },
    { title: "入库时间", dataIndex: "inventory_entry_at", width: 132, ellipsis: true, render: (v: string | null) => formatDateTimeMinute(v) },
    { title: "入库操作人", dataIndex: "inventory_operator", width: 100, ellipsis: true, render: (v: string | null) => inventoryCellValue(v) },
    {
      title: "成本",
      dataIndex: "cost_amount",
      width: 90,
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    { title: "游戏/产品类型", key: "account_game_type", width: 80, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_type_label || (row.account_game_type ? gameLabel(row.account_game_type) : null)) },
    { title: "游戏账号/产品", key: "account_game_account", width: 120, ellipsis: true, render: (_v, row) => inventoryCellValue(row.account_game_account) },
    { title: "业务模式", key: "business_mode", width: 80, ellipsis: true, render: (_v, row) => {
      const mode = row.business_mode ?? row.account_business_mode;
      return mode ? BUSINESS_MODE_LABEL[mode] ?? mode : inventoryCellValue(null);
    } },
    { title: "业务类型", dataIndex: "inventory_type", width: 68, ellipsis: true, render: (v: string | null) => v ? BUSINESS_TYPE_LABEL[v] ?? v : inventoryCellValue(v) },
    {
      title: "在手时间",
      width: 68,

      // key 必须与 scopes.py 的 ListColumn 注册（inventory_age）一致，
      // 否则 arrangeColumns 按 columnKey 匹配不到，隐藏/调序配置对它无效。
      key: "inventory_age",
      // 天数与档位都由后端下发（AccountOut.inventory_age_days / _level），
      // 此处不做任何日期减法，也不再按 7/30 天判色。
      render: (_value, row) => (
        row.account.inventory_age_days == null
          ? inventoryCellValue(null)
          : (
            <StatusTag
              status={row.account.status}
              color={row.account.inventory_age_level ? INVENTORY_AGE_COLOR[row.account.inventory_age_level] : undefined}
              label={`${row.account.inventory_age_days}天`}
            />
          )
      ),
    },
    { title: "状态", key: "status", dataIndex: "account_status", width: 68, render: (_v: string | undefined, row) => <StatusTag status={row.account.status === "WAITING" ? "IN_STOCK" : "OUT_OF_STOCK"} optionSet="INVENTORY_STATUS" /> },
    {
      title: "操作",
      key: "actions",
      width: 420,
      render: (_value, row) => renderInventoryRowActions(row, context, can),
    },
  ];
  return arrangeColumns(columns);
}
