import { isValidElement } from "react";
import type { ColumnsType } from "antd/es/table";
import { MoneyText } from "@/shared/ui/MoneyText";

/** 手机摘要使用原列的权限按钮和确认流程，利润来自当前列表页的服务端汇总。 */
export function mobileCustomerColumns<T>(
  columns: ColumnsType<T>, title: string, profit: (row: T) => string | null | undefined,
): ColumnsType<T> {
  return [...columns.map(column => {
    if (column.key !== "actions" || !("render" in column) || !column.render) return column;
    const render = column.render;
    return { ...column, render: (value: unknown, row: T, index: number) => {
      const cell = render(value, row, index);
      return isValidElement(cell)
        ? <details className="customer-record-actions"><summary>操作</summary>{cell}</details>
        : cell;
    } };
  }), { key: "list_profit", title, render: (_value, row) => {
    const amount = profit(row);
    return amount == null ? "—" : <MoneyText value={amount} />;
  } }];
}
