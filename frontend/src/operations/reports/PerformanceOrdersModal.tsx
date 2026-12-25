import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { PerformanceOrder, PerformanceOrderView } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { useReport, type ReportRange } from "./shared";

export type PerformanceSelection = { title: string; view: PerformanceOrderView; user_id?: number; order_type?: string };

export function PerformanceOrdersModal({ selection, period, teamId, onClose, onChanged }: {
  selection: PerformanceSelection; period: ReportRange["params"]; teamId?: number | null; onClose: () => void; onChanged: () => void;
}) {
  const { can } = useSession();
  const [order, setOrder] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const { view, user_id, order_type } = selection;
  const { data, error, loading, reload } = useReport(() => reportsApi.performanceOrders({
    ...period, view, user_id, ...(order_type ? { order_type } : {}), team_id: teamId ?? undefined, limit: size, offset: (page - 1) * size,
  }), [period.from, period.to, view, user_id, order_type, teamId, size, page]);
  const correcting = usePageCorrection(page, size, data?.total, setPage, { includeMobile: true });
  const showOrder = order !== null && can("order.read");
  const columns: ColumnsType<PerformanceOrder> = [
    { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => view !== "assigned" && can("order.read")
      ? <PermissionButton permission="order.read" type="link" className="report-value-link" onClick={() => setOrder(row.order_id)}>{number}</PermissionButton> : number },
    { key: "day", title: "分润日期", dataIndex: "day" },
  ];
  if (view === "assigned") {
    const amount = (v: string) => <MoneyText value={v} tone="auto" />;
    const rate = (v: string) => v + "%";
    columns.push(
      { key: "profit", title: "整单利润", dataIndex: "profit", align: "right", render: amount },
      { key: "rate", title: user_id ? "个人分润占比" : "所选人员占比", dataIndex: "rate", align: "right", render: rate },
      { key: "staff_rate", title: "员工合计占比", dataIndex: "staff_rate", align: "right", render: rate },
      { key: "performance", title: "折算业绩", dataIndex: "performance", align: "right", render: amount },
    );
  } else {
    columns.push({ key: "reason", title: "原因", dataIndex: "reason" });
  }
  return <><BusinessActionModal open={!showOrder} title={selection.title} onCancel={onClose} footer={null} width={880}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable<PerformanceOrder> rows={data?.items ?? []} columns={columns} rowKey="order_id"
      h5Summary={columns.map(column => String(column.key))} loading={loading || correcting} loadFailed={!!error}
      controlledPaging page={page} pageSize={size} total={data?.total ?? 0}
      onPageChange={(next, nextSize) => { setSize(nextSize); setPage(size === nextSize ? next : 1); }}
      emptyText="当前范围内没有对应订单" />
  </BusinessActionModal>{showOrder && <OrderDetailDialog orderId={order} onClose={() => setOrder(null)} onChanged={() => { reload(); onChanged(); }} />}</>;
}
