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
import { Skeleton, Spin, Tabs, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { useMemo, useState } from "react";
import type { NotificationCategory } from "../../shared/api/notifications.api";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import { H5LatestMessages } from "@h5/workbench/notifications/H5LatestMessages";
import "./notifications.css";

const stockGamePattern = /^(订单 .+? · )([^·]+)( · 成本 )/;
function needsGameName(item: { notification_type?: string | null; message: string }) {
  return item.notification_type === "INVENTORY_AGING" && stockGamePattern.test(item.message);
}

export function Notifications(props: Parameters<typeof useNotifications>[0] & { onPartyNavigate?: (path: string) => void }) {
  const display = new Map((useOptionSet("BUSINESS_OVERVIEW_REMINDERS") ?? []).map(({ value, label }) => [value, label]));
  const inboxTitle = display.get("inbox_title") || "我的消息";
  const [h5Open, setH5Open] = useState(false);
  const [todoTab, setTodoTab] = useState<NotificationCategory>("latest");
  const expanded = props.todoOnly || !props.mobile || h5Open;
  const inboxState = useNotifications({ ...props, preview: !expanded });
  const {
    canCheckProof, refreshing, selected, notifications, notificationDetails, pendingDetails,
    notificationError, reminderSyncError, notificationLoading, categories, category, setCategory,
    retryItem, setReload, retryReminders, failedDetails, detailsRetrying, retryDetails,
    hasMore, scrollRef, loadMore, refreshSyncedReminders, openNotification, ordered,
  } = inboxState;
  const activeTab = props.todoOnly ? categories.find(tab => tab.key === todoTab)?.key ?? "latest" : category;
  const visibleRows = props.todoOnly ? ordered.filter(item => matchesTodoTab(item, activeTab)) : ordered;
  const { gameLabel } = useGameReferences(
    (selected && needsGameName(selected)) || ordered.some(needsGameName),
  );
  const displayMessage = (item: { notification_type?: string | null; message: string }) =>
    item.notification_type === "INVENTORY_AGING"
      ? item.message.replace(stockGamePattern, (_match, prefix: string, game: string, suffix: string) => `${prefix}${gameLabel(game)}${suffix}`)
      : item.message;
  const { actionLabel, openRow, dialogs } = useNotificationActions(props, inboxState, displayMessage);
  const { dataOwnerKey, role, permissions, teamIds, ownerScope } = useSession();
  const scope = JSON.stringify([inboxState.access, category, activeTab, props.active]);
  const controls = useInboxManagement(scope, props.active !== false, notificationLoading || refreshing, inboxState.reloadInbox);
  const selection = useInboxSelection(scope, visibleRows, controls);
  const reviewed = useProofReminders(props.active !== false && !!props.onPartyNavigate && canCheckProof && category === "funds", dataOwnerKey, true);
  const proofOwner = props.mobile ? JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort()]) : dataOwnerKey;
  const pausePreview = !expanded && props.active === false;
  const proofs = useProofReminders((props.active !== false || pausePreview) && !!props.onPartyNavigate && canCheckProof,
    proofOwner, false, pausePreview);
  const showProofs = isCombinedInbox(activeTab) || activeTab === "funds";
  const proofRows = showProofs ? [...(proofs?.items.slice(0, expanded ? undefined : LATEST_PREVIEW_SIZE) ?? []), ...(reviewed?.items ?? [])] : [];
  const moreReviews = reviewed && reviewed.total > reviewed.items.length;
  const proofReminder = proofRows.length ? proofRows.map(row =>
    <ProofRow key={row.flow_no} row={row} source={row.reviewed_at ? reviewed : proofs}
      expanded={expanded} mobile={props.mobile} navigate={props.onPartyNavigate} />
  ) : null;
  const pendingIds = useMemo(() => new Set(pendingDetails), [pendingDetails]);
  // 首次展开随内容定高，切分类后保持同一滚动窗口，避免下方卡片跟随消息数量移动。
  const reserveHeight = props.mobile && notificationLoading && !refreshing && !ordered.length;
  const content = (
    <>

        <Tabs tabBarExtraContent={selection.trigger} activeKey={activeTab} onChange={(value) => {
          const list = scrollRef.current;
          if (props.todoOnly) {
            setTodoTab(value as NotificationCategory);
            if (list) list.scrollTop = 0;
            return;
          }
          if (props.mobile && list) list.style.setProperty("--message-list-height", "var(--message-list-limit)");
          setCategory(value as NotificationCategory);
        }} items={categories} />
        {selection.toolbar}
        <div ref={scrollRef} className="notifications__scroll" aria-busy={notificationLoading}
          data-reserve-height={reserveHeight || undefined}
          onScroll={(event) => { const el = event.currentTarget; if (el.scrollTop <= 0 && refreshSyncedReminders()) return; if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) void loadMore(); }}>
        {reminderSyncError && category !== "sale" ? <div><Typography.Text type="warning">提醒同步失败。</Typography.Text> <button type="button" onClick={retryReminders}>重试</button></div> : null}
        {notificationError ? <div><Typography.Text type="warning">{notificationError}</Typography.Text> <button type="button" onClick={() => { if (retryItem) void openNotification(retryItem); else if (notifications.length) void loadMore(); else setReload((n) => n + 1); }}>重试</button></div> : null}
        {failedDetails.length ? <div><Typography.Text type="warning">分润详情加载失败。</Typography.Text> <button type="button" disabled={detailsRetrying} onClick={() => void retryDetails()}>重试分润详情</button></div> : null}
        {proofReminder || visibleRows.length ? (
          <ul className="notifications__items" role="list">
            {proofReminder}
            {showProofs && proofs && proofs.total > proofs.items.length && <li>
              <LocalActionButton type="link" onView={() => props.onPartyNavigate?.("/funds?tab=reconciliations&proof=all")}>查看全部 {proofs.total} 笔异常</LocalActionButton>
            </li>}
            {moreReviews && <li><LocalActionButton type="link" onView={() => props.onPartyNavigate?.("/funds?tab=reconciliations&proof=all&reviewed=1")}>查看全部已核对记录</LocalActionButton></li>}
            {visibleRows.map(item => <InboxRowControls key={item.id} item={item} controls={controls} mobile={props.mobile}
              batch={selection.batch} toggle={() => selection.toggle(item.id)}>
              <MessageRow item={item} mobile={props.mobile}
              disabled={refreshing || controls.pending} description={actionLabel(item)} onOpen={() => selection.batch ? selection.toggle(item.id) : openRow(item)}
              message={displayMessage(item)} detail={notificationDetails[item.id]} pending={pendingIds.has(item.id)} /></InboxRowControls>)}
          </ul>
        ) : (
          notificationError || (!refreshing && (notificationLoading || hasMore)) ? null : <Typography.Text type="secondary" className={props.mobile ? undefined : "notification-empty"}>
            {!props.mobile && <InboxOutlined aria-hidden />}{category === "todo" ? "暂无待办" : display.get("inbox_empty") || "暂无消息"}
          </Typography.Text>
        )}
        {hasMore && !notificationError && (props.todoOnly || !!ordered.length) &&
          <LocalActionButton type="link" disabled={notificationLoading || refreshing}
            onView={() => void loadMore()}>{props.todoOnly ? "加载更多待办" : "加载更多消息"}</LocalActionButton>}
        {notificationLoading && (refreshing || ordered.length ? <Spin size="small" aria-label="正在更新消息" /> :
          <div role="status" aria-label="正在加载消息"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>)}
        </div>
    </>
  );
  if (props.todoOnly) return (
    <section aria-label="消息待办" className="notifications--expanded task-list">
      {controls.error && <div role="alert">{controls.error}</div>}
      {content}
      {dialogs}
    </section>
  );
  const inbox = expanded && <ListCard headingLevel={3} title={props.mobile ? undefined : inboxTitle}>{content}</ListCard>;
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
