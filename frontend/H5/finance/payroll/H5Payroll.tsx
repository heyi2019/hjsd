import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import type { PayrollRow } from "@/shared/api/payroll.api";
import { fieldsOf, isActionColumn, RecordFields, summaryFields } from "../../shared/ui/H5TableRecord";
import "./H5Payroll.css";

const summaryKeys = ["user_name", "status", "payable", "remaining"];

/** 操作沿用工资表的权限和禁用条件，仅在展开后放到明细末尾。 */
export function h5PayrollLayout<T extends PayrollRow>(columns: ColumnsType<T>, history: (row: T) => ReactNode) {
  const fields = fieldsOf(columns);
  const summary = summaryFields(fields, summaryKeys);
  const amounts = fields.filter(field => !summary.includes(field) && !isActionColumn(field));
  const actions = fields.filter(field => isActionColumn(field));
  return {
    columns: summary,
    h5Summary: summaryKeys,
    h5Details: (row: T) => <div className="h5-detail-panel payroll-detail">
      <RecordFields fields={amounts} row={row} index={0} className="payroll-breakdown" />
      {history(row)}
      {actions.length > 0 && <RecordFields fields={actions} row={row} index={0} className="payroll-actions" />}
    </div>,
  };
}
