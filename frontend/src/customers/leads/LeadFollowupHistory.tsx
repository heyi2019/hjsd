import { useMemo } from "react";
import { Spin, Typography } from "antd";
import { leadsApi } from "@/shared/api/customers.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { ErrorBanner } from "@/shared/ui";
import { usePartyDetail } from "../shared/usePartyDetail";

export function LeadFollowupHistory({ id }: { id: number }) {
  const selection = useMemo(() => ({ id }), [id]);
  const { detailData, detailError, detailLoading, loadDetail } = usePartyDetail(selection, leadsApi.history);
  return <section aria-label="需求跟进记录">
    <h3 className="ui-title-spaced">跟进记录</h3>
    {detailError ? <ErrorBanner error={detailError} onRetry={loadDetail} /> : detailLoading ? <Spin size="small" /> :
      detailData?.length ? detailData.map(row => <article key={row.id}>
        <Typography.Text type="secondary">{formatDateTimeMinute(row.created_at)} · {row.created_by}</Typography.Text>
        <p className="customer-followup-note">{row.note}</p>
      </article>) : <Typography.Text type="secondary">暂无需求跟进记录</Typography.Text>}
  </section>;
}
