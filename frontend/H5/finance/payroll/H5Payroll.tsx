import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { ClockCircleOutlined, ExclamationCircleFilled } from "@ant-design/icons";
import type { PayrollMonth, PayrollRow } from "@/shared/api/payroll.api";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { StatRow } from "@/shared/ui";
import { H5Disclosure } from "../../shared/ui/H5Disclosure";
import { h5FinanceTotalsClass } from "../shared/H5FinanceReport";
import { fieldsOf, isActionColumn, RecordFields, summaryFields } from "../../shared/ui/H5TableRecord";
import "./H5Payroll.css";

const summaryKeys = ["user_name", "status", "payable", "remaining"];

export function H5PayrollTotals({ summary, onRemaining }: { summary: PayrollMonth["summary"]; onRemaining?: () => void }) {
  const { payable, paid, remaining, payment_due } = summary;
  return <div className="payroll-totals">
    <StatRow className={h5FinanceTotalsClass(payable, paid, remaining)} items={[
      { label: "应发", icon: <FinanceMetricArt inline kind="payable" />, amount: payable, yuan: true },
      { label: "已发", icon: <FinanceMetricArt inline kind="paid" />, amount: paid, yuan: true },
      { label: "待发", amount: remaining, yuan: true, onClick: onRemaining, icon: payment_due &&
        <span className="payroll-due" role="status"><ClockCircleOutlined aria-hidden />已到发薪日</span> },
    ]} />
    <div className="payroll-art">
      <FinanceMetricArt kind="remaining" />
    </div>
  </div>;
}

export function H5PayrollPending({ count, children }: { count: number; children: ReactNode }) {
  return <H5Disclosure className="payroll-pending-warning" summary={<>
    <ExclamationCircleFilled aria-hidden />
    <span><strong>{count} 笔</strong>订单分润人员未确定，请先处理再结算</span>
  </>}>
    {children}
  </H5Disclosure>;
}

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
