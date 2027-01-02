import { Tabs } from "antd";
import { useState } from "react";
import type { NotificationCategory } from "@/shared/api/notifications.api";
import { useNotificationInbox, type NotificationInboxProps } from "./useNotificationInbox";

export function TodoNotifications(props: Omit<NotificationInboxProps, "onInboxReady">) {
  const [tab, setTab] = useState<NotificationCategory>("latest");
  const { activeTab, categories, scrollRef, selection, controls, content, dialogs } =
    useNotificationInbox(props, { expanded: true, todoTab: tab });

  return <section aria-label="我的待办" className="notifications--expanded task-list">
    {controls.error && <div role="alert">{controls.error}</div>}
    <Tabs tabBarExtraContent={selection.trigger} activeKey={activeTab} items={categories.map(entry => {
      const counts = props.counts;
      const count = counts && (entry.key === "latest" ? counts.sale + counts.contract + counts.funds
        : entry.key === "inventory" || entry.key === "todo" ? undefined : counts[entry.key]);
      return { ...entry, label: count == null ? entry.label : entry.label + " " + count };
    })} onChange={(value) => {
      setTab(value as NotificationCategory);
      const list = scrollRef.current;
      if (list) list.scrollTop = 0;
    }} />
    {content}
    {dialogs}
  </section>;
}
