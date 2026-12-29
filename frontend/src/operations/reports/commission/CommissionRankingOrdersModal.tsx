import { reportDetailIcons } from "../reportDetailIcons";
import { RightOutlined } from "@ant-design/icons";
import { H5AnalysisTitle, H5CommissionSummary } from "@h5/operations/reports/H5AnalysisDetail";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import { useRef, useState } from "react";
import { reportsApi } from "@/shared/api/reports.api";
import type { CommissionOrderGroup } from "@/shared/api/types/reporting";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { validCommission } from "../reportValidation";
import { useReport } from "../shared";

export function CommissionRankingOrdersModal({ person, from, to, teamId, teamName, onClose, onChanged }: {
  person: { id: number; name: string }; from?: string; to?: string; teamId: number | null; teamName?: string; onClose: () => void; onChanged: () => void;
}) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const dialog = useRef<OrderDetailHandle>(null);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const { data, loading, error, reload } = useReport(() => reportsApi.commission({
    from, to, ...(teamId != null ? { team_id: teamId } : {}), all_people: true, user_id: person.id,
    allocation_status: "confirmed", limit: size, offset: (page - 1) * size, sort_desc: true,
  }), [person.id, from, to, teamId, page, size], validCommission);
  const correcting = usePageCorrection(page, size, data?.total.order_count, setPage, { includeMobile: true });
  const title = person.name + " · 已确认分润订单";
  const period = from && from === to ? from : from || to ? `${from ?? "最早"} 至 ${to ?? "今天"}` : "全部期间";
  const team = teamId == null ? "全部团队" : teamName ?? `团队 ${teamId}`;
  return <OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { reload(); onChanged(); }}>
    <BusinessActionModal open
    wrapClassName={mobile ? "h5-analysis-detail h5-performance-detail" : undefined}
    desktopPresentation={{ icon: reportDetailIcons.commission }}
    title={mobile ? <H5AnalysisTitle kind="commission" title={title} /> : title}
    onCancel={onClose} footer={null} width={680}>
    {mobile ? <H5CommissionSummary period={period} team={team} total={data?.total} />
      : <p aria-label="查询范围">{period}{" · "}{team}</p>}
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {!mobile && data && <p>共 {data.total.order_count} 单　个人分润合计 <MoneyText value={data.total.profit_base} strong /></p>}
    <DataTable<CommissionOrderGroup> h5HideSinglePage rowKey="order_id" rows={data?.order_groups ?? []} loading={loading || correcting} loadFailed={!!error}
      controlledPaging page={page} pageSize={size} total={data?.total.order_count ?? 0}
      onPageChange={(next, nextSize) => { setPage(nextSize === size ? next : 1); setSize(nextSize); }}
      h5Summary={["order_no", "profit_base"]} emptyText="当前范围没有已确认分润订单" columns={[
        { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => can("order.read")
          ? <PermissionButton type="link" className="report-value-link" permission="order.read" onClick={() => dialog.current?.open(row.order_id)}>
              {number}{mobile && <RightOutlined aria-hidden />}
            </PermissionButton>
          : number },
        { key: "profit_base", title: "个人分润", dataIndex: "profit_base", align: "right", render: value => <MoneyText value={value} tone="auto" /> },
      ]} />
  </BusinessActionModal>
  </OrderDetailLauncher>;
}
