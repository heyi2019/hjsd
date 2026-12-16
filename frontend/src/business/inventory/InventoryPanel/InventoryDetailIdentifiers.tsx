import { Descriptions } from "antd";
import type { ColumnsType } from "antd/es/table";
import { columnKey } from "@/shared/lib/listColumns";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import type { InventoryOrderRow } from "./types";

export function inventoryIdentifierValues(stockNo: string | null | undefined, orderNo: string | null | undefined) {
  return {
    stock_no: { label: "库存编号", value: stockNo },
    order_no: { label: "订单号", value: orderNo },
  };
}

export function visibleInventoryIdentifiers(columns: ColumnsType<InventoryOrderRow>, stockNo?: string | null, orderNo?: string | null) {
  const visible = new Set(columns.filter(column => !column.hidden).map(columnKey));
  return Object.entries(inventoryIdentifierValues(stockNo, orderNo)).flatMap(([key, { label, value }]) =>
    visible.has(key) && value && value !== "-"
      ? [{ key, label, value }]
      : []);
}

export function InventoryDetailIdentifiers({ columns, stockNo, orderNo }: {
  columns: ColumnsType<InventoryOrderRow>;
  stockNo?: string | null;
  orderNo?: string | null;
}) {
  const items = visibleInventoryIdentifiers(columns, stockNo, orderNo).map(({ key, label, value }) => ({
    key, label, children: <CopyableValue inline label={label} value={value} />,
  }));
  return items.length > 0 ? <Descriptions column={2} size="small" colon={false} items={items} /> : null;
}
