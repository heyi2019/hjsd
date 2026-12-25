import { CommentOutlined } from "@ant-design/icons";
import { Descriptions, Spin, Typography } from "antd";
import { leadsApi } from "@/shared/api/customers.api";
import { LeadDetailFields } from "../leads/LeadDetailFields";
import { StatusTag } from "@/shared/ui";
import { useMemo, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { wechatApi } from "@/shared/api/wechat.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { usePartyDetail } from "../shared/usePartyDetail";

export function CustomerLatestFollowup({ customerId, onOpen }: { customerId: number; onOpen: (id: number) => void }) {
  const mobile = useH5Viewport();
  const selection = useMemo(() => ({ id: customerId }), [customerId]);
  const { detailData: row, detailError, detailLoading, loadDetail } = usePartyDetail(selection, wechatApi.latestCustomerFollowup);
  const [original, setOriginal] = useState<{ id: number } | null>(null);
  const source = usePartyDetail(original, leadsApi.get);
  return <section aria-label="最近一次人工跟进">
    <h3 className="ui-title-spaced customer-detail__section-title"><CommentOutlined aria-hidden />最近一次人工跟进</h3>
    {detailLoading ? <Spin size="small" aria-label="正在加载跟进记录" /> : detailError
      ? <ErrorBanner error={detailError} onRetry={loadDetail} /> : row ? <>
        <Descriptions size="small" bordered={!mobile} column={mobile ? 1 : 2} colon={false}>
          <Descriptions.Item label="跟进时间">{formatDateTimeMinute(row.created_at)}</Descriptions.Item>
          <Descriptions.Item label="操作人">{row.created_by}</Descriptions.Item>
          <Descriptions.Item label="跟进内容" span="filled"><span className="customer-followup-note">{row.note ||
            ("status_code" in row && row.status_code ? `状态更新为${row.status_label || row.status_code}` : "已清除跟进状态")}</span></Descriptions.Item>
        </Descriptions>
        {"lead_id" in row ? <><PermissionButton permission="lead.read" type="link" onClick={() => setOriginal(original ? null : { id: row.lead_id })}>{original ? "收起原需求" : "查看原需求"}</PermissionButton>
          {source.detailLoading && <Spin size="small" />}
          <ErrorBanner error={source.detailError} onRetry={source.loadDetail} />
          {source.detailData && <LeadDetailFields row={source.detailData} status={lead => <StatusTag optionSet="LEAD_STATUS" status={lead.status} />} />}
        </> : <PermissionButton permission="wechat.read" type="link" onClick={() => onOpen(row.conversation_id)}>查看原会话</PermissionButton>}
      </> : <Typography.Text type="secondary">暂无人工跟进记录</Typography.Text>}
  </section>;
}
