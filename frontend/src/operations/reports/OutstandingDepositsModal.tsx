import { reportDetailIcons } from "./reportDetailIcons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AnalysisTitle, h5ReportCashflow } from "@h5/operations/reports/H5AnalysisDetail";
import { H5HeldSummary } from "@h5/operations/reports/data_center/H5ReportDetail";
import "@h5/shared/ui/H5PeriodReport.css";
import { RightOutlined } from "@ant-design/icons";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { CashflowRecordModal } from "@/finance/cashflow/CashflowRecordLink";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import { useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { depositsApi } from "@/shared/api/deposits.api";
import type { Deposit } from "@/shared/api/types/finance";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useReport } from "./shared";

export function OutstandingDepositsModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const dialog = useRef<OrderDetailHandle>(null);
  const [flow, setFlow] = useState<{ number: string; poolId: number; poolName: string; permission: string } | null>(null);
  const showFlow = flow && can(flow.permission);
  const columns: ColumnsType<Deposit> = [
    { key: "flow_no", title: "占用流水号", render: (_, row) => {
      const number = row.action_history?.find(action => action.action === "HOLD")?.flow_no;
      const permission = row.ledger_type === "STUDIO" ? "cashflow.read.studio" : "cashflow.read";
      return number && can(permission) ? <PermissionButton type="link" className="report-value-link" permission={permission}
        onClick={() => setFlow({ number, poolId: row.pool_id, poolName: row.pool_name ?? "—", permission })}>
        {number}{mobile && <RightOutlined aria-hidden />}
      </PermissionButton> : number ?? "—";
    } },
    { key: "ledger_type", title: "押金性质", dataIndex: "ledger_type", render: value => value === "STUDIO" ? "工作室运营押金" : "业务押金" },
    { key: "party", title: "合作方", render: (_, row) => row.counterparty_name || row.counterparty_no || "待关联" },
    { key: "customer", title: "客户", render: (_, row) => row.customer_name || row.customer_no || "—" },
    { key: "order", title: "来源订单", render: (_, row) => row.ledger_type === "BUSINESS" && row.source_order_no && row.source_order_id && can("order.read")
      ? <PermissionButton type="link" className="report-value-link" permission="order.read" onClick={() => dialog.current?.open(row.source_order_id!)}>
        {row.source_order_no}{mobile && <RightOutlined aria-hidden />}
      </PermissionButton> : "—" },
    { key: "paid_on", title: "实缴日期", dataIndex: "paid_on" },
    { key: "held_as_of_today", title: "今日在押", dataIndex: "held_as_of_today", align: "right", render: value => <MoneyText value={value} /> },
  ];
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const { data, loading, error, reload } = useReport(() => depositsApi.page({
    outstanding_only: true, by_amount: true, limit: size, offset: (page - 1) * size,
  }), [page, size]);
  const correcting = usePageCorrection(page, size, data?.total, setPage, { includeMobile: true });
  return <><OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { reload(); onChanged(); }}>
    <BusinessActionModal open={!showFlow} wrapClassName={mobile ? "h5-analysis-detail h5-held-detail" : undefined}
    desktopPresentation={{ icon: reportDetailIcons.held }}
    title={mobile ? <H5AnalysisTitle kind="held" title="今日在押明细" /> : "今日在押明细"} onCancel={onClose} footer={null} width={760}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {data?.totals && (mobile ? <H5HeldSummary amount={data.totals.held} /> :
      <p>在押合计 <MoneyText value={data.totals.held} strong /></p>)}
    <DataTable<Deposit> h5HideSinglePage columns={columns} rows={data?.items ?? []} rowKey="id" loading={loading || correcting} loadFailed={!!error}
      className="h5-paired-records" h5Summary={["flow_no", "held_as_of_today", "party", "paid_on"]} emptyText="当前无在押余额"
      controlledPaging page={page} pageSize={size} total={data?.total ?? 0}
      onPageChange={(next, nextSize) => { setSize(nextSize); setPage(nextSize === size ? next : 1); }} />
  </BusinessActionModal>
  </OrderDetailLauncher>
    {showFlow && <CashflowRecordModal {...flow} presentation={mobile ? h5ReportCashflow : undefined} close={() => setFlow(null)} />}
  </>;
}
