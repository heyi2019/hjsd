import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { fieldsOf, isActionColumn, RecordFields } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import "./H5LedgerSummary.css";
import "./H5OrderDetail.css";

export function renderLedgerActions<T>(columns: ColumnsType<T>, row: T | undefined): ReactNode {
  if (!row) return null;
  const actions = fieldsOf(columns).find(column => columnKey(column) === "actions");
  return actions?.render ? actions.render(undefined, row, 0) as ReactNode : null;
}

// 沿用台账已按权限和列表配置筛选的列。详情摘要按列 key 取值，保留业务列的定制渲染。
export function H5LedgerSummary<T>({ columns, row, exclude = [], splitTime, copyValues }: {
  columns: ColumnsType<T>;
  row: T;
  splitTime?: boolean;
  exclude?: readonly string[];
  copyValues?: Readonly<Partial<Record<string, { label: string; value: string | null | undefined }>>>;
}) {
  const fields = fieldsOf(columns)
    .filter(column => !isActionColumn(column) && !exclude.includes(columnKey(column)))
    .map(column => {
      const key = columnKey(column);
      const render = column.render;
      if (splitTime && render && ["inventory_entry_at", "sale_at"].includes(key)) {
        return {
          ...column,
          render: (...args: Parameters<typeof render>) => {
            const result = render(...args);
            if (typeof result !== "string") return result;
            const parts = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(result);
            if (!parts) return result;
            const [, date, time] = parts;
            return <time dateTime={`${date}T${time}`}>{date} <span>{time}</span></time>;
          },
        };
      }
      const copy = copyValues?.[key];
      const value = copy?.value;
      if (!copy || !value?.trim() || value === "-" || value === "—") return column;
      return { ...column, render: () => <CopyableValue inline label={copy.label} value={value} /> };
    });
  if (!fields.length) return null;
  return <RecordFields className="h5-detail-group h5-detail-fields h5-ledger-summary" fields={fields} row={row} index={0} />;
}
