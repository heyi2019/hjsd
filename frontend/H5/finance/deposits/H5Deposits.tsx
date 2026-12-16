import { MoneyText } from "@/shared/ui/MoneyText";
import { H5DetailTable } from "../../shared/ui/H5Detail/H5DetailTable";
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
