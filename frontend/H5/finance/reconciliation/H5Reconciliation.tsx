import type { AccountCheckResult } from "@/shared/api/types/finance";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { MoneyText, StatusTag } from "@/shared/ui";
import { H5DetailTable } from "../../shared/ui/H5Detail/H5DetailTable";
import "./H5Reconciliation.css";

type Account = AccountCheckResult["items"][number];

export function H5AccountSummary({ row }: { row: Account }) {
  return <div className="h5-check-summary">
    <strong>{row.pool_name}</strong>
    <StatusTag status={row.matched ? "MATCHED" : "OPEN"} color={row.matched ? "success" : "warning"}
      label={row.matched ? "账内一致" : "需核查"} />
    <div className="h5-check-amounts">
      <span>余额<MoneyText value={row.system_balance} yuan /></span>
      <span>流水<b>{row.flow_count}</b>笔</span>
    </div>
  </div>;
}

type Operation = { action: string; time: string; operator: string };

export function H5ReconciliationHistory({ rows }: { rows: Operation[] }) {
  return <H5DetailTable<Operation> ariaLabel="动作明细" className="h5-reconciliation-history"
    rows={rows} rowKey={row => `${row.action}-${row.time}`} columns={[
      { title: "动作", dataIndex: "action" },
      { title: "时间", dataIndex: "time", className: "h5-action-time", render: formatDateTimeMinute },
      { title: "操作人", dataIndex: "operator", render: name => name || "—" },
    ]} />;
}
