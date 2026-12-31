import { notificationsApi, type NotificationCategory } from "@/shared/api/notifications.api";
import type { NotificationItem } from "@/shared/api/types/common";
import { isCombinedInbox } from "./notificationCategories";

export function withReadTime(id: number, read_at: NotificationItem["read_at"]) {
  return (items: NotificationItem[]) => items.map(item => item.id === id ? { ...item, read_at } : item);
}

// 最新和待办按业务顺序展示，其他分类使用服务端返回的已读位置。
export async function markNotificationRead(item: NotificationItem, category: NotificationCategory) {
  const result = await notificationsApi.markReadBatch([item.id], category);
  const combined = isCombinedInbox(category);
  if (!result.read_ids.includes(item.id) || (!combined && !result.read_at)) {
    throw new Error("标记已读失败，请重试。");
  }
  if (combined) return;
  return (current: NotificationItem[]) => {
    const remaining = current.filter(entry => entry.id !== item.id);
    const updated = { ...item, read_at: result.read_at };
    const position = remaining.findIndex(entry => entry.id === result.next_read_id);
    if (position < 0) return [...remaining, updated];
    if (!remaining[position].read_at) remaining[position] = { ...remaining[position], read_at: updated.read_at };
    remaining.splice(position, 0, updated);
    return remaining;
  };
}
