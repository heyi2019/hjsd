import { DetailLoading } from "@/shared/ui/PageLoading";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { CommentOutlined } from "@ant-design/icons";
import { Descriptions, Pagination, Skeleton, Space, Typography } from "antd";
import { leadsApi } from "@/shared/api/leads.api";
import { LeadDetailFields, pendingLeadLabel } from "../leads/LeadDetailFields";
import { StatusTag } from "@/shared/ui";
import { useCallback, useMemo, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { wechatApi, type CustomerFollowup } from "@/shared/api/wechat.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { usePartyDetail } from "../shared/detail/usePartyDetail";

export function CustomerLatestFollowup({ customerId, onOpen }: { customerId: number; onOpen: (id: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState(1);
  const selection = useMemo(() => ({ id: customerId }), [customerId]);
  const latest = usePartyDetail(expanded ? null : selection, wechatApi.latestCustomerFollowup);
  const pageSize = 10;
  const fetchHistory = useCallback(async (id: number, signal: AbortSignal) => {
    const result = await wechatApi.customerFollowups(id, (page - 1) * pageSize, pageSize, signal);
    assertPageResponse(result);
    return result;
  }, [page]);
  const pageSelection = useMemo(() => expanded ? { id: customerId, page } : null, [customerId, expanded, page]);
  const history = usePartyDetail(pageSelection, fetchHistory);
  const correcting = usePageCorrection(page, pageSize, history.detailData?.total, setPage, { includeMobile: true });
  const active = expanded ? history : latest;
  const rows = expanded ? history.detailData?.items : latest.detailData ? [latest.detailData] : [];
  return <section aria-label="最近一次人工跟进" className="ui-stack">
    <Space wrap><h3 className="ui-title-spaced customer-detail__section-title"><CommentOutlined aria-hidden />{expanded ? "全部人工跟进" : "最近一次人工跟进"}</h3>
      <PermissionButton permission="customer.read" type="link" aria-expanded={expanded} onClick={() => { setExpanded(!expanded); setPage(1); }}>{expanded ? "收起全部跟进" : "查看全部跟进"}</PermissionButton>
    </Space>
    {active.detailLoading || correcting ? <div role="status" aria-label="正在加载跟进记录"><Skeleton active title={false} paragraph={{ rows: expanded ? 3 : 1 }} /></div> : active.detailError
      ? <ErrorBanner error={active.detailError} onRetry={active.loadDetail} /> : rows?.length ? rows.map(row =>
        <FollowupRecord key={`${"lead_id" in row ? "lead" : "wechat"}-${row.id}`} row={row} customerId={customerId} onOpen={onOpen} />)
      : <Typography.Text type="secondary">暂无人工跟进记录</Typography.Text>}
    {expanded && !correcting && history.detailData && (page > 1 || history.detailData.total > pageSize) &&
      <Pagination size="small" current={page} pageSize={pageSize} total={history.detailData.total} showSizeChanger={false} onChange={setPage} />}
  </section>;
}

function FollowupRecord({ row, customerId, onOpen }: { customerId: number; row: CustomerFollowup; onOpen: (id: number) => void }) {
  const mobile = useH5Viewport();
  const [original, setOriginal] = useState<{ id: number } | null>(null);
  const fetchSource = useCallback((id: number, signal: AbortSignal) => leadsApi.get(id, customerId, signal), [customerId]);
  const source = usePartyDetail(original, fetchSource);
  return <article>
        <Descriptions size="small" bordered={!mobile} column={mobile ? 1 : 2} colon={false}>
          {"source_customer_no" in row && row.source_customer_no &&
            <Descriptions.Item label="合并前客户" span="filled">{row.source_customer_no}</Descriptions.Item>}
          <Descriptions.Item label="跟进时间"><time dateTime={row.created_at}>{formatDateTimeMinute(row.created_at)}</time></Descriptions.Item>
          <Descriptions.Item label="操作人">{row.created_by}</Descriptions.Item>
          <Descriptions.Item label="跟进内容" span="filled"><span className="customer-followup-note">{row.note ||
            ("status_code" in row && row.status_code ? `状态更新为${row.status_label || row.status_code}` : "已清除跟进状态")}</span></Descriptions.Item>
        </Descriptions>
        {"lead_id" in row ? <><PermissionButton permission="lead.read" type="link" onClick={() => setOriginal(original ? null : { id: row.lead_id })}>{original ? "收起原需求" : "查看原需求"}</PermissionButton>
          {source.detailLoading && <DetailLoading compact message="正在加载原需求详情…" />}
          <ErrorBanner error={source.detailError} onRetry={source.loadDetail} />
          {source.detailData && (source.detailData.customer_id !== customerId ? <Typography.Text>需求已换绑，仅显示本客户的历史跟进。</Typography.Text> :
            <LeadDetailFields customerId={customerId} row={source.detailData} status={lead => <StatusTag label={pendingLeadLabel(lead)} optionSet="LEAD_STATUS" status={lead.status} />} />)}
        </> : <PermissionButton permission="wechat.read" type="link" onClick={() => onOpen(row.conversation_id)}>查看原会话</PermissionButton>}
  </article>;
}
