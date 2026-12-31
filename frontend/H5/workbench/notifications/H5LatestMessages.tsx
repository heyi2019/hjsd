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

export function H5LatestMessages({ inboxTitle, expanded, onToggle, items, displayMessage, onOpen, loading, refreshing, error, onRetry, reminder, children }: Props) {
  return <div className="h5-latest-messages">
    <header>
      <h3><BellFilled aria-hidden />{expanded ? inboxTitle : "最新消息"}{!expanded && loading && (refreshing || items.length > 0) && <Spin size="small" aria-label="正在更新消息" />}</h3>
      <H5DisclosureButton expanded={expanded} label={expanded ? "收起消息" : "查看全部消息"} onClick={onToggle}>
        {expanded ? "收起消息" : "全部消息"}
      </H5DisclosureButton>
    </header>
    {expanded ? children : <section aria-label="最新消息">
      {reminder}
      {items.slice(0, LATEST_PREVIEW_SIZE).map((item) => <button type="button" key={item.id} disabled={refreshing} className="h5-latest-messages__row" onClick={() => onOpen(item)}>
        <MessageIcon item={item} />
        <span>
          {item.is_pinned && <strong className="h5-latest-messages__pin">置顶</strong>}
          {highlightOrderNumbers(displayMessage(item))}
        </span>
        {item.created_at && <time dateTime={item.created_at}>{formatDateTimeMinute(item.created_at)}</time>}
      </button>)}
      <DataState className="h5-latest-messages__notice" loading={loading && !refreshing && !items.length}
        loadingLabel="正在加载消息" loadingContent={<Skeleton active title={false} paragraph={{ rows: LATEST_PREVIEW_SIZE }} />} errorText={error} onRetry={onRetry} retryText="点击重试"
        emptyText={reminder || items.length ? null : "暂无最新消息"} />
    </section>}
  </div>;
}
