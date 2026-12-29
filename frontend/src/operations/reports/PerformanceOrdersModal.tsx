import { reportDetailIcons } from "./reportDetailIcons";
import { RightOutlined } from "@ant-design/icons";
import { H5AnalysisTitle } from "@h5/operations/reports/H5AnalysisDetail";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { PerformanceOrder, PerformanceOrderView } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { MonthlyAmountTrend } from "./charts/MonthlyAmountTrend";
import { reportMonthPeriod, useReport, type ReportRange } from "./shared";

export type PerformanceSelection = { title: string; view: PerformanceOrderView; user_id?: number; order_type?: string };

export function PerformanceOrdersModal({ selection, period, teamId, onClose, onChanged }: {
  selection: PerformanceSelection; period: ReportRange["params"]; teamId?: number | null; onClose: () => void; onChanged: () => void;
}) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [month, setMonth] = useState("");
  const dialog = useRef<OrderDetailHandle>(null);
  const [periodPage, setPeriodPage] = useState(1);
  const [monthPage, setMonthPage] = useState(1);
  const page = month ? monthPage : periodPage;
  const setPage = month ? setMonthPage : setPeriodPage;
  const dates = month ? reportMonthPeriod(month, period) : period;
  const [periodSize, setPeriodSize] = useState(20);
  const [monthSize, setMonthSize] = useState(20);
  const size = month ? monthSize : periodSize;
  const setSize = month ? setMonthSize : setPeriodSize;
  const { view, user_id, order_type } = selection;
  const personal = view === "assigned" && user_id != null;
  const iconKind = personal ? "performance" : view;
  const { data, error, loading, reload } = useReport(() => reportsApi.performanceOrders({
    ...dates, view, user_id, ...(order_type ? { order_type } : {}), team_id: teamId ?? undefined, limit: size, offset: (page - 1) * size,
  }), [dates.from, dates.to, view, user_id, order_type, teamId, size, page]);
  const correcting = usePageCorrection(page, size, data?.total, setPage, { includeMobile: true });
  const columns: ColumnsType<PerformanceOrder> = [
    { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => can("order.read")
      ? <PermissionButton permission="order.read" type="link" className="report-value-link" onClick={() => dialog.current?.open(row.order_id)}>
          {number}{mobile && <RightOutlined aria-hidden />}
        </PermissionButton> : number },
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
  return <OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { reload(); onChanged(); }}>
    <BusinessActionModal open
    wrapClassName={mobile ? "h5-analysis-detail h5-performance-detail" : undefined}
    desktopPresentation={{ icon: reportDetailIcons[iconKind] }}
    title={mobile
      ? <H5AnalysisTitle kind={iconKind} title={selection.title} period={month || undefined} />
      : month ? selection.title + " · " + month : selection.title}
    onCancel={month ? () => setMonth("") : onClose} footer={null} width={880}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {personal && <div hidden={!!month || !data || !!error}>
      <MonthlyAmountTrend title="个人月度业绩" permission="report.performance.read" months={data?.months ?? []} inspect={value => { setMonthPage(1); setMonth(value); }} />
    </div>}
    <DataTable<PerformanceOrder> h5HideSinglePage rows={data?.items ?? []} columns={columns} rowKey="order_id"
      h5Summary={columns.map(column => String(column.key))} loading={loading || correcting} loadFailed={!!error}
      controlledPaging page={page} pageSize={size} total={data?.total ?? 0}
      onPageChange={(next, nextSize) => { setSize(nextSize); setPage(size === nextSize ? next : 1); }}
      emptyText="当前范围内没有对应订单" />
  </BusinessActionModal>
  </OrderDetailLauncher>;
}
