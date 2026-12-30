import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { FileTextOutlined } from "@ant-design/icons";
import { Collapse, Empty, Pagination, Segmented, Skeleton, Space, Spin } from "antd";
import { useCallback, useMemo, useState } from "react";
import { leadsApi } from "@/shared/api/leads.api";
import type { Customer, Lead } from "@/shared/api/types/customers";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { ErrorBanner, MoneyText, StatusTag } from "@/shared/ui";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ProfileLeadRegistration } from "./ProfileLeadRegistration";
import { LeadDetailFields, pendingLeadLabel } from "../leads/LeadDetailFields";
import { usePartyDetail } from "../shared/detail/usePartyDetail";

const pageSize = 5;
export function CustomerLeadSection({ customer, inline }: { customer: Customer; inline?: boolean }) {
  const customerId = customer.id;
  const [creating, setCreating] = useState(false);
  const [scope, setScope] = useState<"OPEN" | "ALL">("OPEN");
  const [page, setPage] = useState(1);
  const selection = useMemo(() => ({ id: customerId, scope, page }), [customerId, scope, page]);
  const statuses = useOptionSet("LEAD_STATUS");
  const openLabel = statuses?.find(option => option.value === "OPEN")?.label || "待跟进";
  const fetchPage = useCallback(async (id: number, signal: AbortSignal) => {
    const result = await leadsApi.page({ customer_id: id, ...(scope === "OPEN" ? { status: "OPEN" } : {}),
      offset: (page - 1) * pageSize, limit: pageSize }, { signal });
    assertPageResponse(result);
    return result;
  }, [page, scope]);
  const { detailData: result, detailLoading, detailError, loadDetail } = usePartyDetail(selection, fetchPage, true);
  const correcting = usePageCorrection(page, pageSize, result?.total, setPage, { includeMobile: true });
  const detailData = correcting ? null : result;
  const status = (row: Lead) => <StatusTag status={row.status} optionSet="LEAD_STATUS" label={pendingLeadLabel(row) ?? (row.status === "OPEN" ? openLabel : undefined)} />;
  return <section aria-label="客户需求" className="ui-stack">
    <Space wrap><h3 className="ui-title-spaced customer-detail__section-title">{inline && <FileTextOutlined aria-hidden />}客户需求</h3>
      {customer.status === "ACTIVE" && <ListActionButton permission="lead.create" onClick={() => setCreating(true)}>新增需求</ListActionButton>}
    </Space>
    <Segmented<"OPEN" | "ALL"> value={scope} options={[{ value: "OPEN", label: openLabel }, { value: "ALL", label: "全部需求" }]}
      onChange={value => { setScope(value); setPage(1); }} />
    <ErrorBanner error={detailError} onRetry={loadDetail} />
    {(detailLoading || correcting) && (detailData ? <Spin size="small" aria-label="正在刷新客户需求" />
      : <div role="status" aria-label="正在加载客户需求"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>)}
    {detailData && (detailData.items.length ? <Collapse items={detailData.items.map(row => ({
      key: row.id, label: <span>{row.target || row.lead_no} · 预算 <MoneyText value={row.budget} yuan /> {status(row)}</span>,
      children: <LeadDetailFields customerId={customerId} row={row} status={status} />,
    }))} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={scope === "OPEN" ? "暂无待跟进需求" : "暂无客户需求"} />)}
    {detailData && (detailData.total > pageSize || page > 1) && <Pagination size="small" current={page} total={detailData.total}
      pageSize={pageSize} showSizeChanger={false} onChange={setPage} />}
    {creating && <ProfileLeadRegistration customer={customer} onDismiss={() => setCreating(false)} onCreated={async () => {
      setCreating(false);
      if (scope === "OPEN" && page === 1) await loadDetail();
      else { setScope("OPEN"); setPage(1); }
    }} />}
  </section>;
}
