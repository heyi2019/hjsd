import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { NotificationItem } from "./types/common";

export type NotificationCategory = "latest" | "todo" | "sale" | "inventory" | "contract" | "funds";

export interface ProfitNotificationDetail {
  notification_id: number;
  order_no: string;
  sale_amount: string | null;
  cost_amount: string | null;
  allocatable_profit: string | null;
  rule_configured?: boolean;
  needs_adjustment?: boolean;
  allocation_block_reason?: string | null;
}

export type TodoCounts = { sale: number; contract: number; funds: number };
export type TodoGroup = keyof TodoCounts;

export type InboxAction = "pin" | "unpin" | "delete" | "read";
export const notificationsApi = {
  manage: (action: InboxAction, ids: number[]) =>
    api.post<{ ids: number[] }>("/notifications/manage", { action, ids }).then(r => r.data),
  revision: () => api.get<{ revision: string }>("/notifications/revision", { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data.revision),
  todoCounts: () => api.get<TodoCounts>("/notifications/todo-counts", { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  list: (params: { todo_group?: TodoGroup; limit: number; category: NotificationCategory; cursor?: string }) => {
    const config: CacheAwareRequestConfig = { params, bypassCache: true };
    return api.get<{ items: NotificationItem[]; next_cursor: string | null }>("/notifications/inbox", config).then(r => r.data);
  },
  syncReminders: () => api.post<{ created: number; resolved?: number; updated?: number }>("/notifications/sync-reminders").then(r => r.data),
  pendingOrder: (notificationId?: number) => api.get<{ order_no: string | null; order_id: number | null; notification_id?: number | null }>("/notifications/pending-order", {
    params: notificationId === undefined ? undefined : { notification_id: notificationId }, bypassCache: true,
  } as CacheAwareRequestConfig).then(r => r.data),
  profitDetails: (ids: number[]) => api.get<ProfitNotificationDetail[]>("/notifications/profit-details", { params: { ids }, paramsSerializer: { indexes: null } }).then(r => r.data),
  markReadBatch: (ids: number[], category: NotificationCategory) => api.post<{ read_ids: number[]; read_at: string | null; next_read_id: number | null }>("/notifications/read", { ids, category }).then(r => r.data),
};
