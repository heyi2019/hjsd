import type { ReactNode } from "react";
import type { NotificationItem } from "@/shared/api/types/common";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { LATEST_PREVIEW_SIZE } from "@/workbench/notifications/useNotifications";
import "./H5LatestMessages.css";

type Props = {
  inboxTitle: string;
  expanded: boolean;
  onToggle: () => void;
  items: NotificationItem[];
  displayMessage: (item: NotificationItem) => string;
  onOpen: (item: NotificationItem) => void;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  children: ReactNode;
};

export function H5LatestMessages({ inboxTitle, expanded, onToggle, items, displayMessage, onOpen, loading, error, onRetry, children }: Props) {
  return <div className="h5-latest-messages">
    <header>
      <strong>{expanded ? inboxTitle : "最新消息"}</strong>
      <button type="button" aria-expanded={expanded} onClick={onToggle}>{expanded ? "收起消息" : "查看全部消息"}</button>
    </header>
    {expanded ? children : <section aria-label="最新消息">
      {items.slice(0, LATEST_PREVIEW_SIZE).map((item) => <button type="button" key={item.id} className="h5-latest-messages__row" onClick={() => onOpen(item)}>
        <span>{item.is_pinned && <strong>置顶 · </strong>}{displayMessage(item)}</span>
        {item.created_at && <time dateTime={item.created_at}>{formatDateTimeMinute(item.created_at)}</time>}
      </button>)}
      {error ? <button type="button" onClick={onRetry}>{error} 点击重试</button>
        : !items.length && <p>{loading ? "正在加载消息…" : "暂无最新消息"}</p>}
    </section>}
  </div>;
}
