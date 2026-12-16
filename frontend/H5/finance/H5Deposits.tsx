import type { ColumnsType } from "antd/es/table";
import type { Deposit } from "@/shared/api/types/finance";
import { columnKey } from "@/shared/lib/listColumns";
import { MoneyText } from "@/shared/ui/MoneyText";
import { H5DetailTable } from "../shared/ui/H5Detail/H5DetailTable";
import { fieldsOf, isActionColumn, RecordFields, summaryFields } from "../shared/ui/H5TableRecord";
import "./H5Deposits.css";

type HistoryRow = {
  key: string;
  label: string;
  date: string;
  operator: string;
  amount?: string;
  flow?: string;
};

export function H5DepositHistory({ rows }: { rows: HistoryRow[] }) {
  return <H5DetailTable<HistoryRow> ariaLabel="动作明细" className="h5-deposit-history"
    rows={rows} rowKey="key" columns={[
      { title: "动作", dataIndex: "label", render: (label, item) => <>{label}<small>{item.date}</small></> },
      { title: "金额", dataIndex: "amount", render: (amount, item) => <>
        <MoneyText value={amount} yuan emptyText="—" />
        {item.flow && <small>{item.flow}</small>}
      </> },
      { title: "操作人", dataIndex: "operator", render: value => value || "—" },
    ]} />;
}

/** 只使用配置过滤后的字段，明细和操作仍由原列渲染。 */
export function h5DepositLayout(columns: ColumnsType<Deposit>) {
  const fields = fieldsOf(columns);
  const primary = summaryFields(fields, ["ledger_type", "status", "paid_amount", "remaining", "counterparty", "customer"]);
  if (!primary.length) {
    const fallback = fields.find(field => !isActionColumn(field));
    if (fallback) primary.push(fallback);
  }
  const details = fields.filter(field => !primary.includes(field));
  return {
    columns: primary,
    h5Summary: primary.map(columnKey),
    h5Details: details.length ? (row: Deposit) =>
      <RecordFields className="h5-detail-panel" fields={details} row={row} index={0} /> : undefined,
  };
}
