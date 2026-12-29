import { useCallback, useMemo } from "react";
import { Skeleton, Typography } from "antd";
import { leadsApi } from "@/shared/api/leads.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { ErrorBanner } from "@/shared/ui";
import { usePartyDetail } from "../shared/detail/usePartyDetail";

export function LeadFollowupHistory({ id, customerId }: { id: number; customerId?: number }) {
  const selection = useMemo(() => ({ id, customerId }), [id, customerId]);
  const fetchHistory = useCallback((key: number) => customerId ? leadsApi.history(key, customerId) : leadsApi.history(key), [customerId]);
  const { detailData, detailError, detailLoading, loadDetail } = usePartyDetail(selection, fetchHistory);
  return <section aria-label="需求跟进记录">
    <h3 className="ui-title-spaced">跟进记录</h3>
    {detailError ? <ErrorBanner error={detailError} onRetry={loadDetail} /> : detailLoading ? <div role="status" aria-label="正在加载需求跟进记录"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div> :
      detailData?.length ? detailData.map(row => <article key={row.id}>
        <Typography.Text type="secondary"><time dateTime={row.created_at}>{formatDateTimeMinute(row.created_at)}</time> · {row.created_by}</Typography.Text>
        <p className="customer-followup-note">{row.note}</p>
      </article>) : <Typography.Text type="secondary">暂无需求跟进记录</Typography.Text>}
  </section>;
}
