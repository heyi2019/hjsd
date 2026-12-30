import { LeadDetailFields } from "@/customers/leads/LeadDetailFields";
import { useMemo, type ReactNode } from "react";
import { leadsApi } from "@/shared/api/leads.api";
import type { Lead } from "@/shared/api/types/customers";
import { usePartyDetail } from "@/customers/shared/detail/usePartyDetail";
import { H5DetailPage } from "@h5/shared/ui/H5DetailPage";
import "../shared/H5CustomerDetail.css";
import "../shared/H5CustomerRecords.css";
import "../shared/H5CustomerProfile.css";

const fetchLead = (id: number | string, signal: AbortSignal) => typeof id === "string" ? leadsApi.getByNumber(id, signal) : leadsApi.get(id, undefined, signal);

export function H5LeadDetail({ id, parent, status, actions }: {
  id: number | string;
  parent: string;
  status: (row: Lead) => ReactNode;
  actions: (row: Lead) => ReactNode;
}) {
  const selection = useMemo(() => ({ id }), [id]);
  const { detailData: row, detailLoading, detailError, loadDetail } = usePartyDetail(selection, fetchLead);
  return <H5DetailPage className="h5-customer-detail"
    title="需求详情" parent={parent} parentLabel={parent.startsWith("/settings") ? "审计记录" : "需求列表"} action={row ? actions(row) : undefined}
    loading={detailLoading} error={detailError} onRetry={loadDetail} emptyText="未找到这条需求">
    {row && <LeadDetailFields row={row} status={status} />}
  </H5DetailPage>;
}
