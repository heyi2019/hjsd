import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { fieldsOf, isActionColumn, RecordFields } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "@/shared/lib/listColumns";

export function renderLedgerActions<T>(columns: ColumnsType<T>, row: T | undefined): ReactNode {
  if (!row) return null;
  const actions = fieldsOf(columns).find(column => columnKey(column) === "actions");
  return actions?.render ? actions.render(undefined, row, 0) as ReactNode : null;
}

// 沿用台账已按权限和列表配置筛选的列。详情摘要按列 key 取值，保留业务列的定制渲染。
export function H5LedgerSummary<T>({ columns, row, exclude = [] }: {
  columns: ColumnsType<T>;
  row: T;
  exclude?: readonly string[];
}) {
  const fields = fieldsOf(columns).filter(column => !isActionColumn(column) && !exclude.includes(columnKey(column)));
  return <RecordFields className="h5-detail-group h5-ledger-summary" fields={fields} row={row} index={0} />;
}
