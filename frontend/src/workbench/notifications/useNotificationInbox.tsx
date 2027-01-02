import { InboxRowControls, useInboxSelection } from "./InboxControls";
import { useInboxManagement } from "./useInboxManagement";
import { isCombinedInbox, matchesTodoTab } from "./notificationCategories";
import { LATEST_PREVIEW_SIZE } from "./inboxEntry";
import { useSession } from "@/shared/state/session";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { InboxOutlined } from "@ant-design/icons";
import { MessageRow, ProofRow } from "./NotificationRow";
import { useNotificationActions } from "./useNotificationActions";
import { useNotifications } from "./useNotifications";
import { useProofReminders } from "./useProofReminders";
import { Skeleton, Spin, Typography } from "antd";
import { useEffect, useMemo, useRef } from "react";
import type { NotificationCategory } from "../../shared/api/notifications.api";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import "./notifications.css";

const stockGamePattern = /^(订单 .+? · )([^·]+)( · 成本 )/;
function needsGameName(item: { notification_type?: string | null; message: string }) {
  return item.notification_type === "INVENTORY_AGING" && stockGamePattern.test(item.message);
}

export type NotificationInboxProps = Omit<Parameters<typeof useNotifications>[0], "todoOnly" | "preview"> & {
  counts?: import("@/shared/api/notifications.api").TodoCounts;
  sharedProofs?: { proofs: ReturnType<typeof useProofReminders> };
  refreshVersion?: number;
  onRevision?: () => void;
  preferenceKey?: string;
  onPartyNavigate?: (path: string) => void;
};

export function useNotificationInbox(props: NotificationInboxProps, { expanded, todoTab, emptyText = "暂无消息" }: {
  expanded: boolean;
  todoTab?: NotificationCategory;
  emptyText?: string;
}) {
  const isTodo = todoTab !== undefined;
  const inboxState = useNotifications({ ...props, todoOnly: isTodo, todoTab, preview: !expanded });
  const {
    canCheckProof, refreshing, selected, notifications, notificationDetails, pendingDetails,
    notificationError, reminderSyncError, notificationLoading, categories: inboxTabs, category, setCategory,
    retryItem, setReload, retryReminders, failedDetails, detailsRetrying, retryDetails,
    hasMore, scrollRef, loadMore, refreshSyncedReminders, openNotification, ordered,
  } = inboxState;
  const categories = isTodo ? inboxTabs.filter(tab => tab.key !== "inventory").map(tab => ({
    ...tab, label: tab.key === "latest" ? "全部" : tab.key === "sale" ? "分润" : tab.label.replace(/消息$/, ""),
  })) : inboxTabs;
  const activeTab = isTodo ? categories.find(tab => tab.key === todoTab)?.key ?? "latest" : category;
  const previousVersion = useRef(props.refreshVersion);
  useEffect(() => {
    if (previousVersion.current === props.refreshVersion) return;
    previousVersion.current = props.refreshVersion;
    inboxState.reloadInbox();
  }, [props.refreshVersion, inboxState.reloadInbox]);
  const { gameLabel } = useGameReferences(
    (selected && needsGameName(selected)) || ordered.some(needsGameName),
  );
  const displayMessage = (item: { notification_type?: string | null; message: string }) =>
    item.notification_type === "INVENTORY_AGING"
      ? item.message.replace(stockGamePattern, (_match, prefix: string, game: string, suffix: string) => `${prefix}${gameLabel(game)}${suffix}`)
      : item.message;
  const { actionLabel, openRow, quickAction, dialogs } = useNotificationActions(props, inboxState, displayMessage);
  const { dataOwnerKey, role, permissions, teamIds, ownerScope } = useSession();
  const scope = JSON.stringify([inboxState.access, category, activeTab, props.active]);
  const controls = useInboxManagement(scope, props.active !== false, notificationLoading || refreshing, managed => {
    if (managed) props.onInboxChange?.(managed === "delete" ? "write" : "read");
    else props.onRevision?.();
    inboxState.reloadInbox();
  });
  const reviewed = useProofReminders(props.active !== false && !!props.onPartyNavigate && canCheckProof && category === "funds", dataOwnerKey, true);
  const proofOwner = props.mobile ? JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort()]) : dataOwnerKey;
  const pausePreview = !expanded && props.active === false;
  const localProofs = useProofReminders(!props.sharedProofs && (props.active !== false || pausePreview) && !!props.onPartyNavigate && canCheckProof,
    proofOwner, false, pausePreview);
  const proofs = props.sharedProofs ? props.sharedProofs.proofs : localProofs;
  const showProofs = isCombinedInbox(activeTab) || activeTab === "funds";
  const proofRows = showProofs ? [...(proofs?.items.slice(0, expanded ? undefined : LATEST_PREVIEW_SIZE) ?? []), ...(reviewed?.items ?? [])] : [];
  const visibleRows = isTodo ? ordered.filter(item => matchesTodoTab(item, activeTab))
    : !expanded ? ordered.slice(0, Math.max(0, LATEST_PREVIEW_SIZE - proofRows.length)) : ordered;
  const selection = useInboxSelection(scope, visibleRows, controls);
  const moreReviews = reviewed && reviewed.total > reviewed.items.length;
  const proofReminder = proofRows.length ? proofRows.map(row =>
    <ProofRow key={row.flow_no} row={row} source={row.reviewed_at ? reviewed : proofs}
      expanded={expanded || !props.mobile} mobile={props.mobile} navigate={props.onPartyNavigate} />
  ) : null;
  const pendingIds = useMemo(() => new Set(pendingDetails), [pendingDetails]);
  // 首次展开随内容定高，切分类后保持同一滚动窗口，避免下方卡片跟随消息数量移动。
  const reserveHeight = props.mobile && notificationLoading && !refreshing && !ordered.length;
  const content = (
    <>
      {selection.toolbar}
      <div ref={scrollRef} className="notifications__scroll" aria-busy={notificationLoading}
          data-reserve-height={reserveHeight || undefined}
          onScroll={(event) => {
          if (!expanded) return;
          const el = event.currentTarget;
          if (el.scrollTop <= 0 && refreshSyncedReminders()) return;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) void loadMore();
        }}>
        {reminderSyncError && category !== "sale" ? <div><Typography.Text type="warning">提醒同步失败。</Typography.Text> <button type="button" onClick={retryReminders}>重试</button></div> : null}
        {notificationError ? <div><Typography.Text type="warning">{notificationError}</Typography.Text> <button type="button" onClick={() => { if (retryItem) void openNotification(retryItem); else if (notifications.length) void loadMore(); else setReload((n) => n + 1); }}>重试</button></div> : null}
        {failedDetails.length ? <div><Typography.Text type="warning">分润详情加载失败。</Typography.Text> <button type="button" disabled={detailsRetrying} onClick={() => void retryDetails()}>重试分润详情</button></div> : null}
        {proofReminder || visibleRows.length ? (
          <ul key={activeTab} className="notifications__items" role="list">
            {proofReminder}
            {expanded && showProofs && proofs && proofs.total > proofs.items.length && <li>
              <LocalActionButton type="link" onView={() => props.onPartyNavigate?.("/funds?tab=reconciliations&proof=all")}>查看全部 {proofs.total} 笔异常</LocalActionButton>
            </li>}
            {moreReviews && <li><LocalActionButton type="link" onView={() => props.onPartyNavigate?.("/funds?tab=reconciliations&proof=all&reviewed=1")}>查看全部已核对记录</LocalActionButton></li>}
            {visibleRows.map(item => <InboxRowControls key={item.id} item={item} controls={controls} mobile={props.mobile}
              quick={isTodo && !pendingIds.has(item.id) ? quickAction(item) : undefined} batch={selection.batch} toggle={() => selection.toggle(item.id)}>
              <MessageRow item={item} mobile={props.mobile}
              disabled={refreshing || controls.pending} description={actionLabel(item)} onOpen={() => selection.batch ? selection.toggle(item.id) : openRow(item)}
              message={displayMessage(item)} detail={notificationDetails[item.id]} pending={pendingIds.has(item.id)} /></InboxRowControls>)}
          </ul>
        ) : (
          notificationError || (!refreshing && (notificationLoading || hasMore)) ? null : <Typography.Text type="secondary" className={props.mobile ? undefined : "notification-empty"}>
            {!props.mobile && <InboxOutlined aria-hidden />}{category === "todo" ? (activeTab === "latest" ? "当前待办已全部处理" : "该分类暂无待办") : emptyText}
          </Typography.Text>
        )}
        {expanded && hasMore && !notificationError && (isTodo || !!ordered.length) &&
          <LocalActionButton type="link" disabled={notificationLoading || refreshing}
            onView={() => void loadMore()}>{isTodo ? "加载更多待办" : "加载更多消息"}</LocalActionButton>}
        {notificationLoading && (refreshing || ordered.length || proofReminder ? <Spin size="small" aria-label="正在更新消息" /> :
          <div role="status" aria-label="正在加载消息"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>)}
      </div>
    </>
  );
  return {
    activeTab, categories, setCategory, scrollRef, selection, controls, content, dialogs,
    actionLabel, displayMessage, openRow, ordered, proofRows, proofReminder, refreshing,
    notificationLoading, notificationError, retryItem, openNotification, setReload,
  };
}
