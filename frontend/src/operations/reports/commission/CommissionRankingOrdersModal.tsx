import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import { useState } from "react";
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
  const [orderId, setOrderId] = useState<number | null>(null);
  const showOrder = orderId !== null && can("order.read");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const { data, loading, error, reload } = useReport(() => reportsApi.commission({
    from, to, ...(teamId != null ? { team_id: teamId } : {}), all_people: true, user_id: person.id,
    allocation_status: "confirmed", limit: size, offset: (page - 1) * size, sort_desc: true,
  }), [person.id, from, to, teamId, page, size], validCommission);
  const correcting = usePageCorrection(page, size, data?.total.order_count, setPage, { includeMobile: true });
  return <><BusinessActionModal open={!showOrder} title={person.name + " · 已确认分润订单"} onCancel={onClose} footer={null} width={680}>
    <p aria-label="查询范围">
      {from && from === to ? from : from || to ? `${from ?? "最早"} 至 ${to ?? "今天"}` : "全部期间"}
      {" · "}{teamId == null ? "全部团队" : teamName ?? `团队 ${teamId}`}
    </p>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {data && <p>共 {data.total.order_count} 单　个人分润合计 <MoneyText value={data.total.profit_base} strong /></p>}
    <DataTable<CommissionOrderGroup> rowKey="order_id" rows={data?.order_groups ?? []} loading={loading || correcting} loadFailed={!!error}
      controlledPaging page={page} pageSize={size} total={data?.total.order_count ?? 0}
      onPageChange={(next, nextSize) => { setPage(nextSize === size ? next : 1); setSize(nextSize); }}
      h5Summary={["order_no", "profit_base"]} emptyText="当前范围没有已确认分润订单" columns={[
        { key: "order_no", title: "订单号", dataIndex: "order_no", render: (number, row) => can("order.read")
          ? <PermissionButton type="link" className="report-value-link" permission="order.read" onClick={() => setOrderId(row.order_id)}>{number}</PermissionButton>
          : number },
        { key: "profit_base", title: "个人分润", dataIndex: "profit_base", align: "right", render: value => <MoneyText value={value} tone="auto" /> },
      ]} />
  </BusinessActionModal>{showOrder && <OrderDetailDialog orderId={orderId} onClose={() => setOrderId(null)}
    onChanged={() => { reload(); onChanged(); }} />}</>;
}
