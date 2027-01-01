import { InboxRowControls, type ManageInbox } from "@/workbench/notifications/InboxControls";
import { NotificationRow } from "@/workbench/notifications/NotificationRow";
import { Skeleton, Spin } from "antd";
import { BellFilled, BellOutlined, CalendarOutlined, ClockCircleOutlined, FileTextOutlined } from "@ant-design/icons";
import { DataState } from "@/shared/ui/DataState";
import { H5DisclosureButton } from "@h5/shared/ui/H5Disclosure";
import type { ReactNode } from "react";
import type { NotificationItem } from "@/shared/api/types/common";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { LATEST_PREVIEW_SIZE } from "@/workbench/notifications/inboxEntry";
import "./H5LatestMessages.css";

type Props = {
  controls: ManageInbox;
  inboxTitle: string;
  expanded: boolean;
  onToggle: () => void;
  items: NotificationItem[];
  displayMessage: (item: NotificationItem) => string;
  onOpen: (item: NotificationItem) => void;
  loading: boolean;
  refreshing?: boolean;
  error: string | null;
  onRetry: () => void;
  actionLabel?: (item: NotificationItem) => string | null;
  reminder?: ReactNode;
  children: ReactNode;
};

function MessageIcon({ item }: { item: NotificationItem }) {
  const type = item.notification_type;
  const Icon = type === "INVENTORY_AGING" ? ClockCircleOutlined
    : type === "INSTALLMENT_OVERDUE" || type === "INSTALLMENT_DUE" ? CalendarOutlined
    : item.entity_type === "order" ? FileTextOutlined : BellOutlined;
  return <Icon aria-hidden className="h5-latest-messages__icon" data-kind={type} />;
}

function highlightOrderNumbers(message: string) {
  return message.split(/(\b(?:HS|TH|DG)\d{4,}\b)/).map((part, index) =>
    index % 2 ? <strong key={index} className="h5-latest-messages__order">{part}</strong> : part,
  );
}

export function H5LatestMessages({ controls, inboxTitle, expanded, onToggle, items, displayMessage, onOpen, loading, refreshing, error, onRetry, actionLabel, reminder, children }: Props) {
  const showSkeleton = loading && !refreshing && !items.length && !reminder;
  return <div className="h5-latest-messages">
    <header>
      <h3><BellFilled aria-hidden />{expanded ? inboxTitle : "最新"}{!expanded && loading && !showSkeleton && <Spin size="small" aria-label="正在更新消息" />}</h3>
      <H5DisclosureButton expanded={expanded} label={expanded ? "收起消息" : "查看全部消息"} onClick={onToggle}>
        {expanded ? "收起消息" : "全部消息"}
      </H5DisclosureButton>
    </header>
    {expanded ? children : <section aria-label="最新消息">
      {reminder}
      {items.slice(0, LATEST_PREVIEW_SIZE).map((item) => <InboxRowControls key={item.id} controls={controls} item={item} preview mobile><NotificationRow preview readAt={item.read_at}
        disabled={refreshing || controls.pending} description={actionLabel?.(item)} onOpen={() => onOpen(item)}>
        <MessageIcon item={item} />
        <span className="h5-latest-messages__text">
          {item.is_pinned && <strong className="h5-latest-messages__pin">置顶</strong>}
          {highlightOrderNumbers(displayMessage(item))}
        </span>
        {item.created_at && <time dateTime={item.created_at}>{formatDateTimeMinute(item.created_at)}</time>}
      </NotificationRow></InboxRowControls>)}
      <DataState className="h5-latest-messages__notice" loading={showSkeleton}
        loadingLabel="正在加载消息" loadingContent={<Skeleton active title={false} paragraph={{ rows: LATEST_PREVIEW_SIZE }} />} errorText={loading ? null : error} onRetry={onRetry} retryText="点击重试"
        emptyText={reminder || items.length ? null : "暂无最新消息"} />
    </section>}
  </div>;
}
