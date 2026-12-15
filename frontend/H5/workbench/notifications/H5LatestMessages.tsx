import { BellFilled, RightOutlined, UpOutlined } from "@ant-design/icons";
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

function highlightOrderNumbers(message: string) {
  return message.split(/(\b(?:HS|TH|DG)\d{4,}\b)/).map((part, index) =>
    index % 2 ? <strong key={index} className="h5-latest-messages__order">{part}</strong> : part,
  );
}

export function H5LatestMessages({ inboxTitle, expanded, onToggle, items, displayMessage, onOpen, loading, error, onRetry, children }: Props) {
  return <div className="h5-latest-messages">
    <header>
      <h3><BellFilled aria-hidden />{expanded ? inboxTitle : "最新消息"}</h3>
      <button type="button" aria-expanded={expanded} aria-label={expanded ? "收起消息" : "查看全部消息"} onClick={onToggle}>
        {expanded ? "收起消息" : "全部消息"}
        {expanded ? <UpOutlined aria-hidden /> : <RightOutlined aria-hidden />}
      </button>
    </header>
    {expanded ? children : <section aria-label="最新消息">
      {items.slice(0, LATEST_PREVIEW_SIZE).map((item) => <button type="button" key={item.id} className="h5-latest-messages__row" onClick={() => onOpen(item)}>
        <span>
          {item.is_pinned && <strong className="h5-latest-messages__pin">置顶</strong>}
          {highlightOrderNumbers(displayMessage(item))}
        </span>
        {item.created_at && <time dateTime={item.created_at}>{formatDateTimeMinute(item.created_at)}</time>}
      </button>)}
      {error ? <button type="button" onClick={onRetry}>{error} 点击重试</button>
        : !items.length && <p>{loading ? "正在加载消息…" : "暂无最新消息"}</p>}
    </section>}
  </div>;
}
