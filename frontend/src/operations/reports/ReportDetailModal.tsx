import { useState } from "react";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { CashflowRecordModal } from "@/finance/cashflow/CashflowRecordLink";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { AnalysisDimension, ReportDetailRow } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { type ReportRange, useReport } from "./shared";

export type DetailSelection =
  | { title: string; direction: "IN" | "OUT" }
  | { title: string; dimension: AnalysisDimension; group: string; overdue?: boolean };

export function ReportDetailModal({ selection, period, onClose }: {
  selection: DetailSelection; period: ReportRange["params"]; onClose: () => void;
}) {
  const [record, setRecord] = useState<ReportDetailRow | null>(null);
  const { can } = useSession();
  const capital = "direction" in selection;
  const inventory = !capital && (selection.dimension === "stock" || selection.dimension === "age");
  const { data, error, loading, reload } = useReport(() => capital
    ? reportsApi.investmentFlows({ ...period, direction: selection.direction })
    : reportsApi.analysisOrders({ ...period, dimension: selection.dimension, group: selection.group, overdue: selection.overdue }),
  [selection, period.from, period.to], Array.isArray);
  const money = (title: string, key: keyof ReportDetailRow) => ({
    title, key, dataIndex: key, align: "right" as const, render: (v: string) => <MoneyText value={v} />,
  });
  const permission = capital ? "cashflow.read.studio" : "order.read";
  const columns: ColumnsType<ReportDetailRow> = [
    { title: capital ? "流水号" : "订单号", key: "number", dataIndex: "number",
      render: (number, row) => can(permission) && (!capital || row.pool_id != null)
        ? <PermissionButton type="link" className="report-value-link" permission={permission} onClick={() => setRecord(row)}>{number}</PermissionButton> : number },
    { title: capital ? "收支日期" : inventory ? "入库日期" : "核算日期", key: "day", dataIndex: "day" },
    ...(capital ? [money("金额", "amount")] : inventory ? [
      { title: "库龄（天）", key: "days", dataIndex: "days" }, money("在库占用", "cost"),
    ] : [money("收入", "income"), money("支出", "cost"), money("订单利润", "profit")]),
  ];
  return <><BusinessActionModal open={!record || !can(permission)} title={selection.title} onCancel={onClose} footer={null} width={840}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable<ReportDetailRow> columns={columns} rows={data ?? []} rowKey="id" pageSize={20}
      h5Summary={columns.map(col => String(col.key))} loading={loading} loadFailed={!!error} />
  </BusinessActionModal>
    {record && can(permission) && (capital && record.pool_id != null
      ? <CashflowRecordModal number={record.number} poolId={record.pool_id} poolName={record.pool_name ?? "—"} close={() => setRecord(null)} />
      : <OrderDetailDialog orderId={record.id} onClose={() => setRecord(null)} onChanged={reload} />)}
  </>;
}
