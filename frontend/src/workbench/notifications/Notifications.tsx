import { Tabs } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { useWorkbenchDisclosure } from "../preferences/useWorkbenchDisclosure";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import type { NotificationCategory } from "@/shared/api/notifications.api";
import { H5LatestMessages } from "@h5/workbench/notifications/H5LatestMessages";
import { LATEST_PREVIEW_SIZE } from "./inboxEntry";
import { useNotificationInbox, type NotificationInboxProps } from "./useNotificationInbox";

export function Notifications(props: NotificationInboxProps) {
  const display = new Map((useOptionSet("BUSINESS_OVERVIEW_REMINDERS") ?? []).map(({ value, label }) => [value, label]));
  const inboxTitle = display.get("inbox_title") || "我的消息";
  const { open: h5Open, change: setH5Open } = useWorkbenchDisclosure(props.preferenceKey);
  const expanded = h5Open || (!props.mobile && !props.preferenceKey);
  const {
    activeTab, categories, setCategory, scrollRef, selection, controls, content, dialogs,
    actionLabel, displayMessage, openRow, ordered, proofRows, proofReminder, refreshing,
    notificationLoading, notificationError, retryItem, openNotification, setReload,
  } = useNotificationInbox(props, { expanded, emptyText: display.get("inbox_empty") || "暂无消息" });
  const inbox = (expanded || !props.mobile) && <ListCard headingLevel={3}
    extra={!props.mobile && props.preferenceKey && <LocalActionButton type="link" onView={() => {
      setCategory("latest");
      setH5Open(!h5Open);
    }}>{expanded ? "收起消息" : "查看全部消息"}</LocalActionButton>} title={props.mobile ? undefined : inboxTitle}>
    <Tabs tabBarExtraContent={selection.trigger} activeKey={activeTab} onChange={(value) => {
      const list = scrollRef.current;
      if (props.mobile && list) list.style.setProperty("--message-list-height", "var(--message-list-limit)");
      if (!expanded) setH5Open(true);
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
