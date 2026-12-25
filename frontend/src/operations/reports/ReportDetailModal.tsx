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
  const capital = "direction" in selection;
  const inventory = !capital && (selection.dimension === "stock" || selection.dimension === "age");
  const { data, error, loading, reload } = useReport(() => capital
    ? reportsApi.investmentFlows({ ...period, direction: selection.direction })
    : reportsApi.analysisOrders({ ...period, dimension: selection.dimension, group: selection.group, overdue: selection.overdue }),
  [selection, period.from, period.to], Array.isArray);
  const money = (title: string, key: keyof ReportDetailRow) => ({
    title, key, dataIndex: key, align: "right" as const, render: (v: string) => <MoneyText value={v} />,
  });
  const columns: ColumnsType<ReportDetailRow> = [
    { title: capital ? "流水号" : "订单号", key: "number", dataIndex: "number" },
    { title: capital ? "收支日期" : inventory ? "入库日期" : "核算日期", key: "day", dataIndex: "day" },
    ...(capital ? [money("金额", "amount")] : inventory ? [
      { title: "库龄（天）", key: "days", dataIndex: "days" }, money("在库占用", "cost"),
    ] : [money("收入", "income"), money("支出", "cost"), money("订单利润", "profit")]),
  ];
  return <BusinessActionModal open title={selection.title} onCancel={onClose} footer={null} width={840}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable<ReportDetailRow> columns={columns} rows={data ?? []} rowKey="id" pageSize={20}
      h5Summary={columns.map(col => String(col.key))} loading={loading} loadFailed={!!error} />
  </BusinessActionModal>;
}
