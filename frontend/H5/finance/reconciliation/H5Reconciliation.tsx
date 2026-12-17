import { CalendarOutlined, ExclamationCircleFilled } from "@ant-design/icons";
import type { AccountCheckResult, FinanceOverview } from "@/shared/api/types/finance";
import { formatDateTimeMinute, money } from "@/shared/lib/format";
import { MoneyText, StatusTag } from "@/shared/ui";
import { H5DetailTable } from "../../shared/ui/H5Detail/H5DetailTable";
import "./H5Reconciliation.css";

type Account = AccountCheckResult["items"][number];

export function H5AccountHeading({ period, count }: { period: string; count: number }) {
  return <>
    <div className="h5-check-period">
      <span><CalendarOutlined aria-hidden />{period}</span>
      {count > 0 && <span>共 {count} 个账户</span>}
    </div>
    {count > 0 && <div className="h5-check-columns" aria-hidden>
      <span>资金账户</span><span className="h5-check-balance">余额</span>
      <span className="h5-check-count">流水</span><span className="h5-check-result">核对结果</span>
    </div>}
  </>;
}

export function H5AccountSummary({ row }: { row: Account }) {
  return <div className="h5-check-summary" data-long={money(row.system_balance).length > 10 || undefined}
    data-many={row.flow_count >= 100 || undefined}>
    <strong>{row.pool_name}</strong>
    <span className="h5-check-balance"><span className="h5-check-label">余额</span><MoneyText value={row.system_balance} yuan /></span>
    <span className="h5-check-count"><span className="h5-check-label">流水</span>{row.flow_count} 笔</span>
    <StatusTag status={row.matched ? "MATCHED" : "OPEN"} color={row.matched ? "success" : "warning"}
      label={row.matched ? "账内一致" : "需核查"} />
  </div>;
}

/** 总览已按全部未核销记录逐笔取绝对值。翻页时保持同一累计值。 */
export function H5OpenReconciliations({ overview }: { overview: FinanceOverview | null }) {
  if (!overview?.open_count) return null;
  return <div className="h5-reconciliation-open" role="group" aria-label="累计未核销对账差异">
    <span><ExclamationCircleFilled aria-hidden />未核销 <strong>{overview.open_count} 笔</strong></span>
    <span>逐笔绝对值合计<MoneyText value={overview.open_difference} yuan strong /></span>
  </div>;
}

export function H5ReconciliationDifference({ value }: { value: string }) {
  const negative = typeof value === "string" && value.startsWith("-");
  return <span className="h5-difference">{negative && "-"}<MoneyText value={negative ? value.slice(1) : value} yuan /></span>;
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
