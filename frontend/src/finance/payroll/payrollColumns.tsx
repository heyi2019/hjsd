import type { Dispatch, Key, SetStateAction } from "react";
import { UserOutlined } from "@ant-design/icons";
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { PayrollRow } from "@/shared/api/payroll.api";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
import { compareMoney } from "@/shared/lib/money";
import { MoneyText, PermissionButton, StatusTag } from "@/shared/ui";
import { payrollRowActions } from "./payrollRowActions";
import type { usePayrollActions } from "./usePayrollActions";

export type PayrollDisplayRow = PayrollRow & { placeholder?: boolean };
const STATUS: Record<PayrollRow["status"], string> = { DRAFT: "待结算", UNPAID: "待发放", PARTIAL: "部分发放", PAID: "已发放", SETTLED: "无需发放", OVERPAID: "超发" };

export const DISPLAY_STATUS = { ...STATUS, EMPTY: "未登记", PENDING: "分润待处理" };
export function displayStatus(row: PayrollDisplayRow) {
  return row.placeholder ? "EMPTY" : (row.pending_order_count ?? row.pending_orders.length) ? "PENDING" : row.status;
}

type ColumnOptions = {
  mobile: boolean;
  displayRows: PayrollDisplayRow[];
  confirmed?: boolean;
  canManage: boolean;
  canPay: boolean;
  fundsReady: boolean;
  actionsBlocked: boolean;
  open: ReturnType<typeof usePayrollActions>["open"];
  expanded: readonly Key[];
  setExpanded: Dispatch<SetStateAction<readonly Key[]>>;
};

export function payrollColumns({
  mobile, displayRows, confirmed, canManage, canPay, fundsReady, actionsBlocked, open, expanded, setExpanded,
}: ColumnOptions) {
  const { showActions, canEditRow, canPayRow } = payrollRowActions(
    confirmed, { canManage, canPay },
  );
  const actionWidth = mobile ? undefined : actionColumnWidth(displayRows, row => [
    canEditRow(row) && 76, canPayRow(row) && 72,
  ]);
  const moneyCell = { width: mobile ? undefined : 124, align: "right" as const, render: (value: string) => <MoneyText value={value} /> };
  const summaryMoney = { ...moneyCell, render: (value: string) => <MoneyText value={value} strong={!mobile} yuan={mobile} /> };
  const columns: ColumnsType<PayrollDisplayRow> = [
    { title: "员工", dataIndex: "user_name", render: mobile
      ? (name: string) => <><UserOutlined className="payroll-avatar" aria-hidden />{name}</> : undefined },
    { title: "分润", dataIndex: "profit", ...moneyCell },
    { title: "奖金", dataIndex: "bonus", ...moneyCell },
    { title: "扣款", dataIndex: "deduction", ...moneyCell },
    { title: "上月结转", dataIndex: "carry", ...moneyCell },
    { title: "扣款前工资", dataIndex: "gross", ...moneyCell },
    { title: mobile ? "应发" : "应付实发", dataIndex: "payable", ...summaryMoney },
    { title: "已发", dataIndex: "paid", ...moneyCell },
    { title: "待发", dataIndex: "remaining", ...moneyCell, render: (value: string) =>
      <span className={!mobile && compareMoney(value, "0") === 1 ? "payroll-outstanding" : undefined}><MoneyText value={value} yuan={mobile} /></span> },
    { title: "状态", dataIndex: "status", render: (value: PayrollRow["status"], row) => {
      const state = displayStatus(row);
      const label = DISPLAY_STATUS[state];
      if (!mobile && state === "PENDING") {
        const id = String(row.user_id);
        return <button type="button" className="payroll-pending-link" aria-expanded={expanded.includes(id)}
          onClick={() => setExpanded(keys => keys.includes(id) ? keys.filter(key => key !== id) : [...keys, id])}>
          {label}（{row.pending_order_count ?? row.pending_orders.length} 笔）
        </button>;
      }
      if (state === "OVERPAID") {
        return <StatusTag status={state} color="warning" label={row.overpaid ? `超发 ¥${row.overpaid}` : label} />;
      }
      const color = row.placeholder ? "default" : (row.pending_order_count ?? row.pending_orders.length) ? "warning"
        : value === "PAID" ? "success" : value === "PARTIAL" || value === "UNPAID" ? "processing" : "default";
      return <StatusTag status={value} color={color} label={label} />;
    } },
    { title: "操作", key: "actions", width: actionWidth, render: (_: unknown, row: PayrollDisplayRow) => <Space wrap size={8}>
      {canEditRow(row) && <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => open("item", row)}>奖金/扣款</PermissionButton>}
      {canPayRow(row) && <PermissionButton permission="payroll.pay" size="small" type={mobile ? "primary" : "default"} disabled={!fundsReady || actionsBlocked} onClick={() => open("payment", row)}>登记发放</PermissionButton>}
    </Space> },
  ];
  return showActions ? columns : columns.filter(column => column.key !== "actions");
}
