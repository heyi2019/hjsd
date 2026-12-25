import { useState } from "react";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ReportDetailModal, type DetailSelection } from "./ReportDetailModal";
import { reportsApi } from "@/shared/api/reports.api";
import type { CustomerBuyer } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { useReport, type ReportRange } from "./shared";

export function CustomerBuyersModal({ group, period, onClose, onChanged }: {
  group: string; period: ReportRange["params"]; onClose: () => void; onChanged: () => void;
}) {
  const { data, error, loading, reload } = useReport(() => reportsApi.customerBuyers({ ...period, group }),
    [group, period.from, period.to]);
  const { can } = useSession();
  const [selection, setSelection] = useState<DetailSelection | null>(null);
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([group, period]), 20);
  usePageCorrection(page, pageSize, data?.length, next => onPageChange(next, pageSize), { includeMobile: true });
  if (selection && can("report.profit.read")) return <ReportDetailModal selection={selection} period={period}
    onClose={() => setSelection(null)} onChanged={() => { reload(); onChanged(); }} />;
  const rows = (data ?? []).map((row, index) => ({ ...row, key: index }));
  return <BusinessActionModal open title={group === "成交买家" ? period.from + " 至 " + period.to + " · 成交买家" : group + " · 买家明细"} onCancel={onClose} footer={null} width={680}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable<CustomerBuyer & { key: number }> rows={rows.slice((page - 1) * pageSize, page * pageSize)} rowKey="key" controlledPaging page={page} pageSize={pageSize} total={rows.length} onPageChange={onPageChange} loading={loading} loadFailed={!!error}
      h5Summary={["name", "customer_no", "count"]} columns={[
        { title: "买家", key: "name", dataIndex: "name", render: name => name ?? "受限客户" },
        { title: "客户编号", key: "customer_no", dataIndex: "customer_no", render: number => number ?? "—" },
        { title: "期内订单数", key: "count", dataIndex: "count", align: "right", render: (count, row) => row.customer_id && can("report.profit.read")
          ? <PermissionButton type="link" className="report-value-link" permission="report.profit.read" onClick={() => setSelection({
            title: (row.name || row.customer_no) + " · 期内订单", dimension: "customer", group, customerOrders: true, customerId: row.customer_id!,
          })}>{count}</PermissionButton> : count },
      ]} emptyText="当前期间没有对应买家" />
  </BusinessActionModal>;
}
