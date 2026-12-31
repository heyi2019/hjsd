import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { openOrderDetail, type OrderDetailRead } from "@/business/shared/order_detail/orderDetailRead";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { AccountBookOutlined } from "@ant-design/icons";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { Descriptions, Typography } from "antd";
import { useEffect, useState } from "react";
import { reportsApi } from "../../shared/api/reports.api";
import type { ProfitNotificationDetail } from "../../shared/api/notifications.api";
import type { CommissionOrderGroup } from "../../shared/api/types/reporting";
import type { NotificationItem } from "../../shared/api/types/common";
import { formatDateTimeMinute, money } from "../../shared/lib/format";
import { CommissionDetailsTable } from "../../operations/reports/commission/CommissionDetailsTable";
import { OrderDetailDialog } from "../../business/shared/order_detail/OrderDetailDialog";

export function ProfitNotificationModal({ mobile, selected, summary, onClose, onPartyNavigate }: { mobile?: boolean; selected: NotificationItem; summary?: ProfitNotificationDetail; onClose: () => void; onPartyNavigate?: (path: string) => void }) {
  const [result, setResult] = useState<{ id: number; loading: boolean; error: boolean; detail: CommissionOrderGroup | null }>({ id: selected.id, loading: true, error: false, detail: null });
  const [attempt, setAttempt] = useState(0);
  const [detailRead, setDetailRead] = useState<OrderDetailRead | null>(null);
  useEffect(() => {
    let cancelled = false;
    setResult({ id: selected.id, loading: true, error: false, detail: null });
    void reportsApi.commission({ notification_id: selected.id }).then((report) => {
      if (!cancelled) setResult({ id: selected.id, loading: false, error: false, detail: report.order_groups[0] ?? null });
    }).catch(() => { if (!cancelled) setResult({ id: selected.id, loading: false, error: true, detail: null }); });
    return () => { cancelled = true; };
  }, [selected.id, attempt]);
  const loading = result.id !== selected.id || result.loading;
  const detail = result.id === selected.id ? result.detail : null;
  return (
    <>
      <FeatureModal presentation="detail" open centered={!mobile} wrapClassName={mobile ? undefined : "desktop-notification-detail profit-notice"} title={<OverlayTitle icon={<AccountBookOutlined />}>订单分润通知详情</OverlayTitle>} onCancel={onClose} footer={null} width={720} destroyOnHidden>
        {loading ? <DetailLoading message="正在加载分润详情…" /> : !detail ? <div><Typography.Text type="warning">{result.error ? "订单详情暂时无法查看。" : summary?.allocation_block_reason ?? "订单详情暂时无法查看。"}</Typography.Text>{result.error && <LocalActionButton type="link" onRetry={() => setAttempt((n) => n + 1)}>重试</LocalActionButton>}</div> : (
          <section className="notifications-detail" aria-label={`订单 ${detail.order_no}`}>
            <Descriptions bordered={!!mobile} size="small" column={mobile ? { xs: 1, sm: 2 } : 2}>
              {mobile && <Descriptions.Item label="订单号">{detail.order_no}</Descriptions.Item>}
              <Descriptions.Item className={mobile ? undefined : "profit-notice__amount"} label="可分配利润">{detail.allocation_unconfigured ? "未配置" : detail.needs_adjustment ? "待调整" : money(summary?.allocatable_profit)}</Descriptions.Item>
              <Descriptions.Item className={mobile ? undefined : "profit-notice__amount"} label="可见人员分润合计">{detail.allocation_unconfigured ? "未配置" : detail.needs_adjustment ? "待调整" : money(detail.personnel_profit_base)}</Descriptions.Item>
              {!mobile && <Descriptions.Item label="订单号">{detail.order_no}</Descriptions.Item>}
              <Descriptions.Item label="入库日期">{detail.inventory_date || "-"}</Descriptions.Item>
              <Descriptions.Item label="出库日期">{detail.outbound_date || "-"}</Descriptions.Item>
              {summary && <Descriptions.Item label="售出金额">{money(summary.sale_amount)}</Descriptions.Item>}
              {summary && <Descriptions.Item label="成本">{money(summary.cost_amount)}</Descriptions.Item>}
              <Descriptions.Item label="分润配置人">{operatorDisplayName(selected.creator_display_name)}</Descriptions.Item>
              <Descriptions.Item label="通知时间">{formatDateTimeMinute(selected.created_at)}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5}>分润明细</Typography.Title>
            <CommissionDetailsTable row={{ ...detail, orders: detail.orders.filter((item) => item.user_id != null) }} />
            <div className="notifications-detail__actions"><LocalActionButton type={mobile ? "link" : "primary"} onView={() => openOrderDetail(detail.order_id, setDetailRead, mobile)}>查看订单详情</LocalActionButton></div>
          </section>
        )}
      </FeatureModal>
      {/* 受控 Modal 必须与外层 Modal 兄弟渲染，不能嵌在 children（否则 ESC/遮罩/z-index/滚动锁互相干扰）。 */}
      {detail && detailRead?.orderId === detail.order_id && <OrderDetailDialog focusAllocation initialRead={detailRead} orderId={detail.order_id} onClose={() => setDetailRead(null)} onPartyNavigate={onPartyNavigate} />}
    </>
  );
}
