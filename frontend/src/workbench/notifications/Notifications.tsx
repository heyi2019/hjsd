import { Tabs } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { useState } from "react";
import type { NotificationCategory } from "@/shared/api/notifications.api";
import { H5LatestMessages } from "@h5/workbench/notifications/H5LatestMessages";
import { LATEST_PREVIEW_SIZE } from "./inboxEntry";
import { useNotificationInbox, type NotificationInboxProps } from "./useNotificationInbox";

export function Notifications(props: NotificationInboxProps) {
  const display = new Map((useOptionSet("BUSINESS_OVERVIEW_REMINDERS") ?? []).map(({ value, label }) => [value, label]));
  const inboxTitle = display.get("inbox_title") || "我的消息";
  const [h5Open, setH5Open] = useState(false);
  const expanded = !props.mobile || h5Open;
  const {
    activeTab, categories, setCategory, scrollRef, selection, controls, content, dialogs,
    actionLabel, displayMessage, openRow, ordered, proofRows, proofReminder, refreshing,
    notificationLoading, notificationError, retryItem, openNotification, setReload,
  } = useNotificationInbox(props, { expanded, emptyText: display.get("inbox_empty") || "暂无消息" });
  const inbox = expanded && <ListCard headingLevel={3} title={props.mobile ? undefined : inboxTitle}>
    <Tabs tabBarExtraContent={selection.trigger} activeKey={activeTab} onChange={(value) => {
      const list = scrollRef.current;
      if (props.mobile && list) list.style.setProperty("--message-list-height", "var(--message-list-limit)");
      setCategory(value as NotificationCategory);
    }} items={categories} />
    {content}
  </ListCard>;
  return (
    <section aria-label="我的消息" className="notifications--expanded">
      {controls.error && <div role="alert">{controls.error}</div>}
      {props.mobile ? <H5LatestMessages controls={controls} actionLabel={actionLabel} reminder={proofReminder} inboxTitle={inboxTitle} expanded={h5Open} onToggle={() => {
        if (h5Open) setCategory("latest");
        setH5Open(!h5Open);
      }} items={ordered.slice(0, Math.max(0, LATEST_PREVIEW_SIZE - proofRows.length))} refreshing={refreshing} displayMessage={displayMessage} onOpen={openRow} loading={notificationLoading}
        error={notificationError} onRetry={() => retryItem ? void openNotification(retryItem) : setReload((n) => n + 1)}>
        {inbox}
      </H5LatestMessages> : inbox}
      {dialogs}
    </section>
  );
}
