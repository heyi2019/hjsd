import { Collapse, Empty, Pagination, Segmented, Spin } from "antd";
import { useCallback, useMemo, useState } from "react";
import { leadsApi } from "@/shared/api/customers.api";
import type { Lead } from "@/shared/api/types/customers";
import { assertPageResponse } from "@/shared/lib/pageResponse";
import { useOptionSet } from "@/shared/lib/optionSets";
import { ErrorBanner, MoneyText, StatusTag } from "@/shared/ui";
import { LeadDetailFields } from "../leads/LeadDetailFields";
import { usePartyDetail } from "../shared/usePartyDetail";

const pageSize = 5;
export function CustomerLeadSection({ customerId }: { customerId: number }) {
  const [scope, setScope] = useState<"OPEN" | "ALL">("OPEN");
  const [page, setPage] = useState(1);
  const selection = useMemo(() => ({ id: customerId }), [customerId]);
  const statuses = useOptionSet("LEAD_STATUS");
  const openLabel = statuses?.find(option => option.value === "OPEN")?.label || "待跟进";
  const fetchPage = useCallback(async (id: number) => {
    const result = await leadsApi.page({ customer_id: id, ...(scope === "OPEN" ? { status: "OPEN" } : {}),
      offset: (page - 1) * pageSize, limit: pageSize });
    assertPageResponse(result);
    return result;
  }, [page, scope]);
  const { detailData, detailLoading, detailError, loadDetail } = usePartyDetail(selection, fetchPage);
  const status = (row: Lead) => <StatusTag status={row.status} optionSet="LEAD_STATUS" label={row.pending_conversion
    ? row.customer_id ? "待关联订单" : "待关联客户" : row.status === "OPEN" ? openLabel : undefined} />;
  return <section aria-label="客户需求" className="ui-stack">
    <h3 className="ui-title-spaced customer-detail__section-title">客户需求</h3>
    <Segmented<"OPEN" | "ALL"> value={scope} options={[{ value: "OPEN", label: openLabel }, { value: "ALL", label: "全部需求" }]}
      onChange={value => { setScope(value); setPage(1); }} />
    <ErrorBanner error={detailError} onRetry={loadDetail} />
    {detailLoading && <Spin size="small" />}
    {detailData && (detailData.items.length ? <Collapse items={detailData.items.map(row => ({
      key: row.id, label: <span>{row.target || row.lead_no} · 预算 <MoneyText value={row.budget} yuan /> {status(row)}</span>,
      children: <LeadDetailFields row={row} status={status} />,
    }))} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={scope === "OPEN" ? "暂无待跟进需求" : "暂无客户需求"} />)}
    {detailData && (detailData.total > pageSize || page > 1) && <Pagination size="small" current={page} total={detailData.total}
      pageSize={pageSize} showSizeChanger={false} onChange={setPage} />}
  </section>;
}
