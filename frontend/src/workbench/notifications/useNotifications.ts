import { canWarmModules } from "@/shared/lib/networkWarmup";
import { pageLoaders } from "@/app/pageLoaders";
import { OrdersLedgerPanel } from "@/business/businessPanels";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { notificationsApi, type NotificationCategory, type ProfitNotificationDetail } from "../../shared/api/notifications.api";
import { useNotificationDetails } from "./useNotificationDetails";
import { useReminderSync } from "./useReminderSync";
import type { NotificationItem } from "../../shared/api/types/common";
import { useSession } from "../../shared/state/session";
import { appMessage } from "../../shared/ui/appFeedback";
import { LATEST_PREVIEW_SIZE, readInboxPage } from "./inboxEntry";

function isPendingAllocation(item: NotificationItem) {
  return item.notification_type === "PROFIT_PENDING" && item.entity_type === "order";
}

export function isProfitNotification(item: NotificationItem) {
  return item.entity_type === "order" && (item.notification_type === "PROFIT_PENDING" || item.notification_type === "PROFIT_ALLOCATED");
}

export function useNotifications({
  onPendingProfitNotificationsClick, cancelPendingProfitNavigation, onInboxReady, warmAllocation = true, active = true, preview = false,
}: {
  onInboxReady?: () => void;
  warmAllocation?: boolean;
  onPendingProfitNotificationsClick?: (id?: number) => void | Promise<void>;
  cancelPendingProfitNavigation?: () => void;
  active?: boolean;
  preview?: boolean;
}) {
  const { dataOwnerKey, can, permissions, role, teamIds, ownerScope } = useSession();
  const [dataOwner, setDataOwner] = useState(dataOwnerKey);
  const [selected, setSelected] = useState<NotificationItem | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const hasAllocationEntry = active && dataOwner === dataOwnerKey && !!onPendingProfitNotificationsClick
    && canViewOrderAllocation(can) && notifications.some(isPendingAllocation);
  useEffect(() => {
    // 消息可见时只准备代码，点击并确认目标订单后才读取分润。
    if (!hasAllocationEntry || !warmAllocation || !canWarmModules()) return;
    void pageLoaders.business().catch(() => undefined);
    void OrdersLedgerPanel.preload();
  }, [hasAllocationEntry, warmAllocation]);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [notificationLoading, setNotificationLoading] = useState(true);
  const [requestedCategory, setCategory] = useState<NotificationCategory>("latest");
  const canCheckProof = can("finance.read") && can("reconciliation.read") && can("reconciliation.resolve")
    && (can("cashflow.read") || can("cashflow.read.studio"));
  const categories = [
    { key: "latest", label: "最新消息", allowed: true },
    { key: "sale", label: "售出消息", allowed: can("notification.profit") },
    { key: "inventory", label: "库存消息", allowed: can("inventory.read") },
    { key: "contract", label: "合约消息", allowed: can("installment.read") },
    { key: "funds", label: "资金消息", allowed: can("cashflow.read") || can("cashflow.read.studio") || can("deposit.read") || can("deposit.read.studio") },
  ].filter(item => item.allowed).map(({ key, label }) => ({ key, label }));
  const category = categories.some(item => item.key === requestedCategory) ? requestedCategory : "latest";
  const [retryItem, setRetryItem] = useState<NotificationItem | null>(null);
  const [reload, setReload] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    items: NotificationItem[];
    details: Record<number, ProfitNotificationDetail>;
  } | null>(null);
  const access = JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort(), preview]);
  const previews = useMemo(() => new Map<NotificationCategory, NonNullable<typeof snapshot>>(), [access]);
  const previousView = useRef({ previews, category, preview });
  const [hasMore, setHasMore] = useState(true);
  const cursor = useRef<{ next?: string; seen: Set<string>; messageIds: Set<number>; done: boolean; generation: number; loading: boolean }>({ seen: new Set(), messageIds: new Set(), done: false, generation: 0, loading: false });
  const detailState = useNotificationDetails((generation) => cursor.current.generation === generation);
  // 正文先展示。摘要结束（包括失败）后再让后台预热占用连接。
  const inboxReady = active && dataOwner === dataOwnerKey && !notificationLoading && !detailState.pending.length;
  useEffect(() => {
    if (inboxReady) onInboxReady?.();
  }, [inboxReady, onInboxReady]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const busy = useRef(new Set<number>());
  const reminderSync = useReminderSync({ active, dataOwnerKey, category, selected, loading: notificationLoading, notificationCount: notifications.length, busy, scrollRef, onRefresh: () => setReload((n) => n + 1) });
  const pageRead = useRecoverableQuery(active);
  const loadMore = async () => {
    const state = cursor.current;
    if (!active || state.loading || state.done) return;
    const token = pageRead.start();
    state.loading = true;
    const generation = state.generation;
    setNotificationLoading(true);
    try {
      const page = await readInboxPage(preview, category, state.next);
      if (cursor.current.generation !== generation) return;
      if (!page || !Array.isArray(page.items) || !(page.next_cursor === null || (typeof page.next_cursor === "string" && page.next_cursor.length > 0))) {
        throw new Error("消息分页数据不完整");
      }
      // 整页校验后再记录游标和编号，避免失败页的部分消息在重试时被跳过。
      if (page.items.some((item) => !Number.isSafeInteger(item?.id))) {
        throw new Error("消息编号异常");
      }
      if (page.next_cursor && state.seen.has(page.next_cursor)) throw new Error("消息分页游标异常");
      if (page.next_cursor) state.seen.add(page.next_cursor);
      // 已读项会从最新消息中移除，跨页去重不能只依赖仍在展示的行。
      const additions = page.items.filter((item) => {
        if (state.messageIds.has(item.id)) return false;
        state.messageIds.add(item.id);
        return true;
      });
      const ids = additions.filter(isProfitNotification).map((item) => item.id);
      setNotifications((current) => [...current, ...additions]);
      void detailState.load(ids, generation);
      state.next = page.next_cursor ?? undefined;
      state.done = !page.next_cursor;
      setHasMore(!state.done);
      setNotificationError(null);
    } catch (error) {
      if (cursor.current.generation !== generation) return;
      pageRead.onFailure(token, error, loadMore);
      setNotificationError("消息加载失败，请重试。");
    } finally {
      if (cursor.current.generation === generation) {
        setSnapshot(null);
        state.loading = false;
        setNotificationLoading(false);
      }
    }
  };
  // 展开、收起或切换分类后，上一视图的分润查询不能再触发跳转。
  useLayoutEffect(() => cancelPendingProfitNavigation, [cancelPendingProfitNavigation, preview, category]);
  useEffect(() => { setSelected(null); }, [active, category, dataOwnerKey]);
  useEffect(() => {
    if (!active) return;
    const firstRead = cursor.current.generation === 0;
    cursor.current = { seen: new Set(), messageIds: new Set(), done: false, generation: cursor.current.generation + 1, loading: true };
    // 分类回访只读预览。游标、去重和已读操作始终使用新请求的结果。
    const previous = previousView.current;
    if (previous.previews === previews && !notificationError && !notificationLoading && !busy.current.size) {
      previews.set(previous.category, { items: notifications, details: detailState.details });
    }
    const retained = previews.get(category);
    previews.delete(category);
    previousView.current = { previews, category, preview };
    setDataOwner(dataOwnerKey);
    // 初次读取已是空列表，写 scrollTop 会迫使浏览器同步布局整个工作台。
    if (!firstRead) {
      setSnapshot(retained ?? null);
      setNotifications([]);
      detailState.reset();
      setNotificationError(null);
      setRetryItem(null);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      setHasMore(true);
      setNotificationLoading(true);
    }
    reminderSync.start();
    cursor.current.loading = false;
    void loadMore();
    return () => { pageRead.invalidate(); cursor.current.generation += 1; };
    // 加载由 active 和用户重试触发；滚动时使用当前游标。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, preview, reload, category, dataOwnerKey, previews]);
  useEffect(() => {
    if (!active || notificationLoading || !hasMore || notificationError) return;
    const el = scrollRef.current;
    const needsMore = preview ? notifications.length < LATEST_PREVIEW_SIZE : el && el.scrollHeight <= el.clientHeight + 1;
    if (needsMore) void loadMore();
    // 只有列表不足以滚动时自动补页。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, preview, notifications.length, notificationLoading, hasMore, notificationError]);

  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "hidden" || notificationLoading || selected || busy.current.size || (scrollRef.current?.scrollTop ?? 0) > 0) return;
      if (category !== "sale") reminderSync.invalidate();
      setReload((n) => n + 1);
    };
    const timer = window.setInterval(refresh, 5 * 60_000);
    if (preview) document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, preview, category, notifications.length, notificationLoading, selected]);

  const openNotification = async (item: NotificationItem) => {
    if (busy.current.has(item.id)) return;
    busy.current.add(item.id);
    const generation = cursor.current.generation;
    let optimisticRead = false;
    try {
      if (isPendingAllocation(item)) {
        // 目标页实际打开分润后再标记；查询失败或无权查看时消息仍保留未读。
        await onPendingProfitNotificationsClick?.(item.id);
        return;
      }
      setNotificationError(null);
      setRetryItem(null);
      cancelPendingProfitNavigation?.();
      setSelected(item);
      if (item.read_at) return;

      previews.clear();
      optimisticRead = true;
      const optimisticReadAt = new Date().toISOString();
      setNotifications((current) => category === "latest" && item.notification_type !== "PROOF_NOTIFY"
        ? current.filter((entry) => entry.id !== item.id)
        : current.map((entry) => entry.id === item.id ? { ...entry, read_at: optimisticReadAt } : entry));

      const result = await notificationsApi.markReadBatch([item.id], category);
      if (cursor.current.generation !== generation) return;
      if (!result.read_ids.includes(item.id) || (category !== "latest" && !result.read_at)) {
        throw new Error("标记已读失败，请重试。");
      }
      if (category !== "latest") {
        setNotifications((current) => {
          const remaining = current.filter((entry) => entry.id !== item.id);
          const updated = { ...item, read_at: result.read_at };
          const position = remaining.findIndex((entry) => entry.id === result.next_read_id);
          if (position >= 0) {
            if (!remaining[position].read_at) remaining[position] = { ...remaining[position], read_at: updated.read_at };
            remaining.splice(position, 0, updated);
          } else remaining.push(updated);
          return remaining;
        });
      }
    } catch {
      if (cursor.current.generation !== generation) return;
      if (optimisticRead) {
        setNotifications((current) => category === "latest" && item.notification_type !== "PROOF_NOTIFY"
          ? [...current.filter((entry) => entry.id !== item.id), item]
            .sort((a, b) => Number(Boolean(b.is_pinned && b.notification_type === "PROFIT_PENDING")) - Number(Boolean(a.is_pinned && a.notification_type === "PROFIT_PENDING"))
              || Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)) || (b.created_at ?? "").localeCompare(a.created_at ?? "") || b.id - a.id)
          : current.map((entry) => entry.id === item.id ? { ...entry, read_at: item.read_at } : entry));
        void appMessage.error("未能保存已读状态，已恢复未读。");
      }
      setNotificationError("标记已读失败，请重试。");
      setRetryItem(item);
    } finally {
      busy.current.delete(item.id);
      reminderSync.refreshWhenSafe();
    }
  };
  const ownerIsCurrent = dataOwner === dataOwnerKey;
  // 切换帧只展示目标分类的只读预览。请求和提醒同步仍由原有 effect 按顺序启动。
  const switching = previousView.current.category !== category || previousView.current.previews !== previews;
  const retained = switching ? previews.get(category) : notificationLoading ? snapshot : null;
  const refreshing = ownerIsCurrent && retained != null;
  const ordered = !ownerIsCurrent ? [] : refreshing ? retained.items : switching ? [] : notifications;
  const retryDetails = () => detailState.retry(cursor.current.generation);
  const retryReminders = reminderSync.retry;
  return { canCheckProof, ownerIsCurrent, selected, setSelected, notifications, refreshing, notificationDetails: refreshing ? retained.details : detailState.details, pendingDetails: detailState.pending, notificationError, reminderSyncError: reminderSync.error, notificationLoading, categories, category, setCategory, retryItem, setReload, retryReminders, failedDetails: detailState.failed, detailsRetrying: detailState.retrying, retryDetails, hasMore, scrollRef, loadMore, refreshSyncedReminders: reminderSync.refreshWhenSafe, openNotification, ordered };
}
