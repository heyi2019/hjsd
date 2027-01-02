import { isPendingAllocation, isProfitNotification, notificationCategories } from "./notificationCategories";
import { markNotificationRead, withReadTime } from "./notificationRead";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { pageLoaders } from "@/app/pageLoaders";
import { OrdersLedgerPanel } from "@/business/businessPanels";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NotificationCategory, ProfitNotificationDetail } from "../../shared/api/notifications.api";
import { useNotificationDetails } from "./useNotificationDetails";
import { useReminderSync } from "./useReminderSync";
import type { NotificationItem } from "../../shared/api/types/common";
import { useSession } from "../../shared/state/session";
import { appMessage } from "../../shared/ui/appFeedback";
import { LATEST_PREVIEW_SIZE, readInboxPage } from "./inboxEntry";

export function useNotifications({
  onPendingProfitNotificationsClick, cancelPendingProfitNavigation, onInboxReady, todoTab, onInboxChange, todoOnly = false, mobile = false, warmAllocation = true, active = true, preview = false,
}: {
  todoOnly?: boolean;
  todoTab?: NotificationCategory;
  onInboxChange?: (reason: "read" | "write" | "sync") => void;
  onInboxReady?: () => void;
  warmAllocation?: boolean;
  mobile?: boolean;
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
  const { categories, canCheckProof } = notificationCategories(can, mobile, role);
  const group = todoOnly && (todoTab === "sale" || todoTab === "funds" || todoTab === "contract")
    && categories.some(entry => entry.key === todoTab) ? todoTab : undefined;
  const category = todoOnly ? "todo" : categories.some(item => item.key === requestedCategory) ? requestedCategory : "latest";
  const [retryItem, setRetryItem] = useState<NotificationItem | null>(null);
  const [reload, setReload] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    items: NotificationItem[];
    details: Record<number, ProfitNotificationDetail>;
  } | null>(null);
  // PC 预览直接切换页签时保留最新三条，只读展示到该分类刷新完成。
  const access = JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort(), mobile && preview, group]);
  const previews = useMemo(() => new Map<NotificationCategory, NonNullable<typeof snapshot>>(), [access]);
  const previousView = useRef({ previews, category, preview });
  const forceFresh = useRef(false);
  const reloadInbox = () => {
    previews.clear();
    forceFresh.current = true;
    setReload(n => n + 1);
  };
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
  const reminderSync = useReminderSync({
    active, dataOwnerKey, category, selected, loading: notificationLoading, notificationCount: notifications.length,
    busy, scrollRef, onChange: () => onInboxChange?.("sync"), onRefresh: () => setReload(n => n + 1),
  });
  const pageRead = useRecoverableQuery(active);
  const loadMore = async () => {
    const state = cursor.current;
    if (!active || state.loading || state.done) return;
    const token = pageRead.start();
    state.loading = true;
    const generation = state.generation;
    setNotificationLoading(true);
    try {
      const page = await readInboxPage(preview, category, state.next, group);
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
      // 分类内标记已读可能改变排序，跨页按消息 ID 去重。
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
  useLayoutEffect(() => cancelPendingProfitNavigation, [cancelPendingProfitNavigation, preview, category, group]);
  useEffect(() => { setSelected(null); }, [active, category, dataOwnerKey, group]);
  useEffect(() => {
    if (!active) return;
    const firstRead = cursor.current.generation === 0;
    cursor.current = { seen: new Set(), messageIds: new Set(), done: false, generation: cursor.current.generation + 1, loading: true };
    // 分类回访只读预览。游标、去重和已读操作始终使用新请求的结果。
    const previous = previousView.current;
    if (!forceFresh.current && previous.previews === previews && !notificationError && !notificationLoading && !busy.current.size) {
      previews.set(previous.category, { items: notifications, details: detailState.details });
    }
    forceFresh.current = false;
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
    // 同屏待办接收主消息的同步结果，切换待办分类只读对应页。
    if (!todoOnly || !onInboxChange) reminderSync.start();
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

  const openNotification = async (item: NotificationItem, shortcut?: () => void) => {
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
      if (shortcut) shortcut();
      else setSelected(item);
      if (item.read_at) return;

      previews.clear();
      optimisticRead = true;
      setNotifications(withReadTime(item.id, new Date().toISOString()));
      const reorder = await markNotificationRead(item, category);
      if (cursor.current.generation !== generation) return;
      onInboxChange?.("read");
      if (category === "latest" && item.hide_after_read) reloadInbox();
      else if (reorder && !item.is_pinned) setNotifications(reorder);
    } catch {
      if (cursor.current.generation !== generation) return;
      if (optimisticRead) {
        setNotifications(withReadTime(item.id, item.read_at));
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
  return { reloadInbox, access, canCheckProof, ownerIsCurrent, selected, setSelected, notifications, refreshing, notificationDetails: refreshing ? retained.details : detailState.details, pendingDetails: detailState.pending, notificationError, reminderSyncError: reminderSync.error, notificationLoading: switching || notificationLoading, categories, category, setCategory, retryItem, setReload, retryReminders, failedDetails: detailState.failed, detailsRetrying: detailState.retrying, retryDetails, hasMore, scrollRef, loadMore, refreshSyncedReminders: reminderSync.refreshWhenSafe, openNotification, ordered };
}
