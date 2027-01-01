import { Tabs } from "antd";
import { useState } from "react";
import type { NotificationCategory } from "@/shared/api/notifications.api";
import { useNotificationInbox, type NotificationInboxProps } from "./useNotificationInbox";

export function TodoNotifications(props: Omit<NotificationInboxProps, "onInboxReady">) {
  const [tab, setTab] = useState<NotificationCategory>("latest");
  const { activeTab, categories, scrollRef, selection, controls, content, dialogs } =
    useNotificationInbox(props, { expanded: true, todoTab: tab });

  return <section aria-label="消息待办" className="notifications--expanded task-list">
    {controls.error && <div role="alert">{controls.error}</div>}
    <Tabs tabBarExtraContent={selection.trigger} activeKey={activeTab} items={categories} onChange={(value) => {
      setTab(value as NotificationCategory);
      const list = scrollRef.current;
      if (list) list.scrollTop = 0;
    }} />
    {content}
    {dialogs}
  </section>;
}
