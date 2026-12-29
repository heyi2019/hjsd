import { reportDetailIcons } from "./reportDetailIcons";
import { useRef, useState } from "react";
import { RightOutlined } from "@ant-design/icons";
import { H5AnalysisTitle, H5BuyerLabel } from "@h5/operations/reports/H5AnalysisDetail";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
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
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{ customerId: number; positions: { element: HTMLElement; top: number }[] } | null>(null);
  const showOrders = Boolean(selection && can("report.profit.read"));
  const restoreBuyer = (open: boolean) => {
    if (!open || !returnTo.current) return;
    const { customerId, positions } = returnTo.current;
    returnTo.current = null;
    const button = list.current?.querySelector<HTMLElement>(`[data-buyer-orders="${customerId}"]`);
    button?.focus({ preventScroll: true });
    positions.forEach(({ element, top }) => { element.scrollTop = top; });
  };
  const rows = (data ?? []).map((row, index) => ({ ...row, key: index }));
  const isBuyerList = group === "成交买家";
  const mobile = useH5Viewport();
  const periodLabel = period.from + " 至 " + period.to;
  const title = isBuyerList ? periodLabel + " · " + group : group + " · 买家明细";
  const renderOrderCount = (count: number, row: CustomerBuyer) => {
    const customerId = row.customer_id;
    if (!customerId || !can("report.profit.read")) return count;
    return <PermissionButton type="link" className="report-value-link" permission="report.profit.read"
      data-buyer-orders={customerId} onClick={event => {
        const positions: { element: HTMLElement; top: number }[] = [];
        let element = event.currentTarget.parentElement;
        while (element && element !== document.body) {
          if (element.scrollTop > 0) positions.push({ element, top: element.scrollTop });
          element = element.parentElement;
        }
        returnTo.current = { customerId, positions };
        setSelection({
          title: (row.name || row.customer_no) + " · 期内订单", dimension: "customer", group, customerOrders: true, customerId,
        });
      }}>{count}{mobile && <RightOutlined aria-hidden />}</PermissionButton>;
  };
  return <><BusinessActionModal open={!showOrders} afterOpenChange={restoreBuyer}
    wrapClassName={mobile ? "h5-analysis-detail h5-analysis-detail--buyers" : undefined}
    desktopPresentation={{ icon: reportDetailIcons.buyers }}
    title={mobile ? <H5AnalysisTitle kind="buyers" title={isBuyerList ? group : title} period={isBuyerList ? periodLabel : undefined} /> : title}
    onCancel={onClose} footer={null} width={680}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    <div ref={list}><DataTable<CustomerBuyer & { key: number }> h5HideSinglePage rows={rows.slice((page - 1) * pageSize, page * pageSize)} rowKey="key" controlledPaging page={page} pageSize={pageSize} total={rows.length} onPageChange={onPageChange} loading={loading} loadFailed={!!error}
      h5Summary={["name", "customer_no", "count"]} columns={[
        { title: mobile ? <H5BuyerLabel /> : "买家", key: "name", dataIndex: "name", render: name => name ?? "受限客户" },
        { title: "客户编号", key: "customer_no", dataIndex: "customer_no", render: number => number ?? "—" },
        { title: "期内订单数", key: "count", dataIndex: "count", align: "right", render: renderOrderCount },
      ]} emptyText="当前期间没有对应买家" /></div>
  </BusinessActionModal>{showOrders && selection && <ReportDetailModal selection={selection} period={period}
    onClose={() => setSelection(null)} onChanged={() => { reload(); onChanged(); }} />}</>;
}
