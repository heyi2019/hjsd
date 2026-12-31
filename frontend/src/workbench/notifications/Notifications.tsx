import { useSession } from "@/shared/state/session";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { ShoppingCartOutlined, BellOutlined, DatabaseOutlined, ScheduleOutlined, SafetyCertificateOutlined, InboxOutlined } from "@ant-design/icons";
import { useProofCount } from "./useProofCount";
import { Alert, Skeleton, Spin, Tabs, Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { useMemo, useState } from "react";
import type { NotificationCategory } from "../../shared/api/notifications.api";
import { formatDateTimeMinute, money } from "../../shared/lib/format";
import { useGameReferences } from "../../shared/hooks/useGameReferences";
import { lazyForm } from "../../shared/ui/LazyForm";
import { isProfitNotification, useNotifications } from "./useNotifications";
import { H5LatestMessages } from "@h5/workbench/notifications/H5LatestMessages";
import "./notifications.css";

const EditOrder = lazyForm(() => import("@/business/orders/ledger/OrderEditDialog").then(m => m.OrderEditDialog), "编辑订单");

const ProfitNotificationModal = lazyForm(() => import("./ProfitNotificationModal")
  .then(({ ProfitNotificationModal }) => ProfitNotificationModal), "分润详情");

const reminderIcons = new Map([
  ["INVENTORY_AGING", DatabaseOutlined],
  ["INSTALLMENT_OVERDUE", ScheduleOutlined],
  ["INSTALLMENT_DUE", ScheduleOutlined],
  ["INSTALLMENT_FOLLOWUP", ScheduleOutlined],
  ["INSTALLMENT_MISSED", ScheduleOutlined],
  ["DEPOSIT_OUTSTANDING", SafetyCertificateOutlined],
]);
const historicalReminder = (kind?: string | null) => reminderIcons.has(kind ?? "");

const stockGamePattern = /^(订单 .+? · )([^·]+)( · 成本 )/;
function needsGameName(item: { notification_type?: string | null; message: string }) {
  return item.notification_type === "INVENTORY_AGING" && stockGamePattern.test(item.message);
}

export function Notifications(props: Parameters<typeof useNotifications>[0] & { mobile?: boolean; onPartyNavigate?: (path: string) => void }) {
  const display = new Map((useOptionSet("BUSINESS_OVERVIEW_REMINDERS") ?? []).map(({ value, label }) => [value, label]));
  const inboxTitle = display.get("inbox_title") || "我的消息";
  const [editOrder, setEditOrder] = useState<{ orderId: number; accountId: number; owner: string }>();
  const [h5Open, setH5Open] = useState(false);
  const expanded = !props.mobile || h5Open;
  const { canCheckProof, ownerIsCurrent, refreshing, selected, setSelected, notifications, notificationDetails, pendingDetails, notificationError, reminderSyncError, notificationLoading, categories, category, setCategory, retryItem, setReload, retryReminders, failedDetails, detailsRetrying, retryDetails, hasMore, scrollRef, loadMore, refreshSyncedReminders, openNotification, ordered } = useNotifications({ ...props, preview: !expanded });
  const { gameLabel } = useGameReferences(
    (selected && needsGameName(selected)) || ordered.some(needsGameName),
  );
  const displayMessage = (item: { notification_type?: string | null; message: string }) =>
    item.notification_type === "INVENTORY_AGING"
      ? item.message.replace(stockGamePattern, (_match, prefix: string, game: string, suffix: string) => `${prefix}${gameLabel(game)}${suffix}`)
      : item.message;
  const { can, dataOwnerKey } = useSession();
  const proofCount = useProofCount(props.active !== false && !!props.onPartyNavigate && canCheckProof, dataOwnerKey);
  const proofReminder = proofCount > 0 && (category === "latest" || category === "funds")
    ? <Alert type="warning" showIcon message={proofCount + " 笔支付凭证异常待核实"}
        action={<LocalActionButton type="link" onView={() => props.onPartyNavigate?.("/funds?tab=reconciliations&proof=all")}>去核对</LocalActionButton>} />
    : null;
  const stockNotice = !props.mobile && selected?.notification_type === "INVENTORY_AGING";
  const messageText = selected ? displayMessage(selected) : "";
  const age = stockNotice && messageText.match(/已超过\s*\d+\s*天/);
  const contractNo = selected && ["INSTALLMENT_DUE", "INSTALLMENT_OVERDUE", "INSTALLMENT_FOLLOWUP", "INSTALLMENT_MISSED"].includes(selected.notification_type ?? "")
    ? selected.message.match(/合约\s+([^·\s]+)/)?.[1] : undefined;
  const pendingIds = useMemo(() => new Set(pendingDetails), [pendingDetails]);
  // 首次展开随内容定高，切分类后保持同一滚动窗口，避免下方卡片跟随消息数量移动。
  const reserveHeight = props.mobile && notificationLoading && !refreshing && !ordered.length;
  const inbox = expanded && (
      <ListCard headingLevel={3} title={props.mobile ? undefined : inboxTitle}>
        <Tabs activeKey={category} onChange={(value) => {
          const list = scrollRef.current;
          if (props.mobile && list) list.style.setProperty("--message-list-height", "var(--message-list-limit)");
          setCategory(value as NotificationCategory);
        }} items={categories} />
        <div ref={scrollRef} className="notifications__scroll" aria-busy={notificationLoading}
          data-reserve-height={reserveHeight || undefined}
          onScroll={(event) => { const el = event.currentTarget; if (el.scrollTop <= 0 && refreshSyncedReminders()) return; if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) void loadMore(); }}>
        {proofReminder}
        {reminderSyncError && category !== "sale" ? <div><Typography.Text type="warning">提醒同步失败。</Typography.Text> <button type="button" onClick={retryReminders}>重试</button></div> : null}
        {notificationError ? <div><Typography.Text type="warning">{notificationError}</Typography.Text> <button type="button" onClick={() => { if (retryItem) void openNotification(retryItem); else if (notifications.length) void loadMore(); else setReload((n) => n + 1); }}>重试</button></div> : null}
        {failedDetails.length ? <div><Typography.Text type="warning">分润详情加载失败。</Typography.Text> <button type="button" disabled={detailsRetrying} onClick={() => void retryDetails()}>重试分润详情</button></div> : null}
        {ordered.length ? (
          <ul className="notifications__items" role="list">
            {ordered.map(item => {
              const isProfit = isProfitNotification(item);
              const Icon = isProfit ? ShoppingCartOutlined : reminderIcons.get(item.notification_type ?? "") ?? BellOutlined;
              const detail = notificationDetails[item.id];
              const message = displayMessage(item);
              return (
                <li key={item.id}>
                  <button type="button" disabled={refreshing} className="notification__button notification__message" onClick={() => void openNotification(item)}>
                    {!props.mobile && <Icon className="message-icon" data-kind={item.notification_type} aria-hidden />}
                    <span className="notification__title" title={message}>{item.is_pinned && <strong>{props.mobile ? "置顶 · " : "置顶"}</strong>}{message}</span>
                    <span className={item.read_at ? "notification__read" : "notification__unread"}>{item.read_at ? "已读" : "未读"}</span>
                    <span className="notification__details">{isProfit ? (detail
                      ? `成本 ${money(detail.cost_amount)} · 售出 ${money(detail.sale_amount)} · ${detail.allocation_block_reason ?? (detail.needs_adjustment ? "分润待调整" : `${item.notification_type === "PROFIT_PENDING" ? "待分配利润" : "可分配利润"} ${detail.allocatable_profit === null ? detail.rule_configured === false ? "未配置分润规则" : "未配置公司比例" : money(detail.allocatable_profit)}`)}`
                      : pendingIds.has(item.id) ? "订单详情加载中" : "订单详情暂不可用") : historicalReminder(item.notification_type) ? "提醒生成时的记录，当前状态可能已变化" : ""}</span>
                    <span className="notification__time">通知时间 {formatDateTimeMinute(item.created_at)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          !!proofReminder || notificationError || (!refreshing && (notificationLoading || hasMore)) ? null : <Typography.Text type="secondary" className={props.mobile ? undefined : "notification-empty"}>
            {!props.mobile && <InboxOutlined aria-hidden />}{display.get("inbox_empty") || "暂无消息"}
          </Typography.Text>
        )}
        {hasMore && !notificationError && !!ordered.length &&
          <LocalActionButton type="link" disabled={notificationLoading || refreshing}
            onView={() => void loadMore()}>加载更多消息</LocalActionButton>}
        {notificationLoading && (refreshing || ordered.length ? <Spin size="small" aria-label="正在更新消息" /> :
          <div role="status" aria-label="正在加载消息"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>)}
        </div>
      </ListCard>
  );
  return (
    <section aria-label="我的消息" className="notifications--expanded">
      {props.mobile ? <H5LatestMessages reminder={proofReminder} inboxTitle={inboxTitle} expanded={h5Open} onToggle={() => {
        if (h5Open) setCategory("latest");
        setH5Open(!h5Open);
      }} items={ordered} refreshing={refreshing} displayMessage={displayMessage} onOpen={openNotification} loading={notificationLoading}
        error={notificationError} onRetry={() => retryItem ? void openNotification(retryItem) : setReload((n) => n + 1)}>
        {inbox}
      </H5LatestMessages> : inbox}
      {props.active !== false && ownerIsCurrent && editOrder?.owner === dataOwnerKey && editOrder && <EditOrder {...editOrder}
        onClose={() => setEditOrder(undefined)} onSaved={() => { setEditOrder(undefined); setReload(n => n + 1); }} />}
      {props.active !== false && ownerIsCurrent && selected?.notification_type === "PROFIT_ALLOCATED" && <ProfitNotificationModal
        mobile={props.mobile}
        selected={selected}
        summary={notificationDetails[selected.id]}
        onClose={() => setSelected(null)}
        onPartyNavigate={props.onPartyNavigate ? (path) => { setSelected(null); props.onPartyNavigate?.(path); } : undefined}
      />}
      {props.active !== false && ownerIsCurrent && selected && selected.notification_type !== "PROFIT_ALLOCATED" && <FeatureModal
        presentation={stockNotice ? "notice" : "detail"} open
        centered={stockNotice} width={stockNotice ? 460 : undefined}
        wrapClassName={props.mobile ? undefined : stockNotice ? "desktop-notification-detail stock-notice" : "desktop-notification-detail"} title={<OverlayTitle icon={<BellOutlined />}>{selected.title}</OverlayTitle>} onCancel={() => setSelected(null)} footer={null}>
        {!props.mobile && <div className="notification-meta">通知时间 {formatDateTimeMinute(selected.created_at)}</div>}
        {age ? <div className="stock-notice__message">
          <strong>{age[0]}</strong>
          <div>{messageText.replace(age[0], "").trim()}</div>
        </div> : messageText}
        {selected.notification_type === "PROOF_NOTIFY" && <div>
          {selected.proof_order_id && selected.proof_account_id && can("order.read") && can("order.update") && <LocalActionButton type="link" onView={() => {
            setEditOrder({ orderId: selected.proof_order_id!, accountId: selected.proof_account_id!, owner: dataOwnerKey });
            setSelected(null);
          }}>有误，去更改</LocalActionButton>}
          {can("finance.read") && can("reconciliation.read") && (can("cashflow.read") || can("cashflow.read.studio"))
            && props.onPartyNavigate && <LocalActionButton type="link" onView={() => {
              setSelected(null);
              props.onPartyNavigate?.("/funds?tab=reconciliations&proof=" + encodeURIComponent(selected.entity_id));
            }}>查看凭证核对</LocalActionButton>}
        </div>}
        {contractNo && can("installment.read") && props.onPartyNavigate && (
          <p><Typography.Link onClick={() => {
            setSelected(null);
            props.onPartyNavigate?.(`/business/collections?filters=all&search=${encodeURIComponent(contractNo)}&exact_contract=1`);
          }}>查看分期合约</Typography.Link></p>
        )}
        {historicalReminder(selected.notification_type) && <p className="muted">提醒生成时的记录，当前状态可能已变化</p>}
      </FeatureModal>}
    </section>
  );
}
