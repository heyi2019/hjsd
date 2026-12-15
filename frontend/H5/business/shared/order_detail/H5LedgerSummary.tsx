import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { columnKey } from "@/shared/lib/listColumns";

export function renderLedgerActions<T>(columns: ColumnsType<T>, row: T | undefined): ReactNode {
  if (!row) return null;
  const actions = columns.find(column => columnKey(column) === "actions");
  return actions?.render?.(undefined, row, 0) as ReactNode;
}

// 沿用台账已按权限和列表配置筛选的列。详情摘要按列 key 取值，保留业务列的定制渲染。
export function H5LedgerSummary<T>({ columns, row, exclude = [] }: {
  columns: ColumnsType<T>;
  row: T;
  exclude?: readonly string[];
}) {
  return <dl className="h5-ledger-summary">
    {columns.map(column => {
      const key = columnKey(column);
      if (key === "actions" || exclude.includes(key)) return null;
      const value = row[key as keyof T];
      const content = column.render?.(value, row, 0) ?? String(value ?? "—");
      return <div key={key}><dt>{column.title as ReactNode}</dt><dd>{content as ReactNode}</dd></div>;
    })}
  </dl>;
}
