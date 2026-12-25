import { reportsApi } from "@/shared/api/reports.api";
import type { CustomerBuyer } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { useReport, type ReportRange } from "./shared";

export function CustomerBuyersModal({ group, period, onClose }: {
  group: string; period: ReportRange["params"]; onClose: () => void;
}) {
  const { data, error, loading, reload } = useReport(() => reportsApi.customerBuyers({ ...period, group }),
    [group, period.from, period.to]);
  const rows = (data ?? []).map((row, index) => ({ ...row, key: index }));
  return <BusinessActionModal open title={group + " · 买家明细"} onCancel={onClose} footer={null} width={680}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <DataTable<CustomerBuyer & { key: number }> rows={rows} rowKey="key" pageSize={20} loading={loading} loadFailed={!!error}
      h5Summary={["name", "customer_no", "count"]} columns={[
        { title: "买家", key: "name", dataIndex: "name", render: name => name ?? "受限客户" },
        { title: "客户编号", key: "customer_no", dataIndex: "customer_no", render: number => number ?? "—" },
        { title: "期内订单数", key: "count", dataIndex: "count", align: "right" },
      ]} emptyText="当前期间没有对应买家" />
  </BusinessActionModal>;
}
