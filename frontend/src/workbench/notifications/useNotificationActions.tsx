import type { NotificationItem } from "@/shared/api/types/common";
import { depositPermission } from "@/finance/deposits/depositPermission";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "@/shared/state/session";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { BellOutlined } from "@ant-design/icons";
import { Typography } from "antd";
import { useEffect, useState } from "react";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { isPendingAllocation } from "./notificationCategories";
import type { useNotifications } from "./useNotifications";
import { lazyForm } from "../../shared/ui/LazyForm";

const TaskDialog = lazyForm(() => import("./NotificationTaskDialog").then(m => m.NotificationTaskDialog), "办理提醒");
const OrderDetail = lazyForm(() => import("@/business/shared/order_detail/OrderDetailDialog").then(m => m.OrderDetailDialog), "库存详情");
const EditOrder = lazyForm(() => import("@/business/orders/ledger/OrderEditDialog").then(m => m.OrderEditDialog), "编辑订单");

const ProfitNotificationModal = lazyForm(() => import("./ProfitNotificationModal")
  .then(({ ProfitNotificationModal }) => ProfitNotificationModal), "分润详情");


type Inbox = ReturnType<typeof useNotifications>;
type Options = Parameters<typeof useNotifications>[0] & {
  onPartyNavigate?: (path: string) => void;
};

export function useNotificationActions(props: Options, inbox: Inbox, displayMessage: (item: NotificationItem) => string) {
  const { category, openNotification, ownerIsCurrent, selected, setSelected, notificationDetails } = inbox;
  const changed = () => {
    props.onInboxChange?.("write");
    inbox.reloadInbox();
  };
  const [editOrder, setEditOrder] = useState<{ orderId: number; accountId: number; owner: string }>();
  const { can, dataOwnerKey } = useSession();
  const [detailOrder, setDetailOrder] = useState<{ id: number; owner: string; allocation?: boolean }>();
  const [task, setTask] = useState<{ item: NotificationItem; action: "pay" | "follow" | "list" | "release"; owner: string }>();
  useEffect(() => { setTask(undefined); setDetailOrder(undefined); }, [dataOwnerKey, props.active, category]);
  const actionsFor = (item: NotificationItem) => {
    const actions: { label: string; run: () => void; action?: NonNullable<typeof task>["action"] }[] = [];
    const add = (label: string, action: NonNullable<typeof task>["action"]) => {
      if (!item.completed_label) actions.push({ label, action, run: () => setTask({ item, action, owner: dataOwnerKey }) });
    };
    if (item.contract_no && can("installment.read")) {
      if (can("installment.pay")) {
        const follow = item.entity_type === "installment_followup";
        if (follow) add("去跟进", "follow");
        add("去收款", "pay");
        if (!follow) add("去跟进", "follow");
      }
    } else if (item.inventory_order_id && can("inventory.read") && can("order.read")) {
      if (can("order.event.post")) add("去上架", "list");
      if (!item.completed_label) actions.push({ label: "查看库存", run: () =>
        setDetailOrder({ id: item.inventory_order_id!, owner: dataOwnerKey }) });
    } else if (item.deposit_ledger && can(depositPermission("release", item.deposit_ledger))) {
      add("去退押金", "release");
    }
    return actions;
  };
  const actionLabel = (item: NotificationItem) => {
    if (item.completed_label) return "查看详情";
    const options = actionsFor(item);
    if (options.length > 1) return "查看办理选项";
    if (options.length) return options[0].label;
    if (isPendingAllocation(item)) {
      if (!props.onPendingProfitNotificationsClick || !canViewOrderAllocation(can)) return null;
      return can("order.allocation.manage") ? "去分配" : "查看分润";
    }
    if (item.notification_type === "PROFIT_ALLOCATED") return "查看分润";
    return "去查看";
  };
  const openRow = (item: NotificationItem) => {
    const options = actionsFor(item);
    const primary = options.length === 1 ? options[0].run : undefined;
    void openNotification(item, item.allocated_order_id && can("order.read")
      ? () => setDetailOrder({ id: item.allocated_order_id!, owner: dataOwnerKey, allocation: canViewOrderAllocation(can) })
      : primary);
  };
  const choices = selected ? actionsFor(selected) : [];
  const stockNotice = !props.mobile && selected?.notification_type === "INVENTORY_AGING";
  const messageText = selected ? displayMessage(selected) : "";
  const age = stockNotice && messageText.match(/已超过\s*\d+\s*天/);
  const contractNo = selected && ["INSTALLMENT_DUE", "INSTALLMENT_OVERDUE", "INSTALLMENT_FOLLOWUP", "INSTALLMENT_MISSED"].includes(selected.notification_type ?? "")
    ? selected.contract_no ?? selected.message.match(/合约\s+([^·\s]+)/)?.[1] : undefined;

  const dialogs = props.active !== false && ownerIsCurrent && <>
    {detailOrder && detailOrder.owner === dataOwnerKey && can("order.read") &&
      <OrderDetail focusAllocation={detailOrder.allocation} orderId={detailOrder.id} onClose={() => setDetailOrder(undefined)} onChanged={() => changed()} onPartyNavigate={props.onPartyNavigate} />}
    {task?.owner === dataOwnerKey && task &&
      actionsFor(task.item).some(entry => entry.action === task.action) && <TaskDialog key={task.item.id + task.action} item={task.item} action={task.action}
        onClose={() => { setTask(undefined); changed(); }} />}
    {editOrder?.owner === dataOwnerKey && editOrder && <EditOrder {...editOrder}
      onClose={() => setEditOrder(undefined)} onSaved={() => { setEditOrder(undefined); changed(); }} />}
    {selected?.notification_type === "PROFIT_ALLOCATED" && <ProfitNotificationModal
      mobile={props.mobile}
      selected={selected}
      summary={notificationDetails[selected.id]}
      onClose={() => setSelected(null)}
      onPartyNavigate={props.onPartyNavigate ? (path) => { setSelected(null); props.onPartyNavigate?.(path); } : undefined}
    />}
    {selected && selected.notification_type !== "PROFIT_ALLOCATED" && <FeatureModal
      presentation={stockNotice ? "notice" : "detail"} open
      centered={stockNotice} width={stockNotice ? 460 : undefined}
      wrapClassName={props.mobile ? undefined : stockNotice ? "desktop-notification-detail stock-notice" : "desktop-notification-detail"} title={<OverlayTitle icon={<BellOutlined />}>{selected.title}</OverlayTitle>} onCancel={() => setSelected(null)}
      footer={choices.length > 1 ? choices.slice().reverse().map(choice =>
        <LocalActionButton key={choice.label} type={choice === choices[0] ? "primary" : "default"}
          onView={() => { setSelected(null); choice.run(); }}>{choice.label}</LocalActionButton>) : null}>
      <div className="notification-meta">通知时间 {formatDateTimeMinute(selected.created_at)}</div>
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
      {selected.deposit_ledger && props.onPartyNavigate && can("finance.read") && <LocalActionButton type="link"
        onView={() => { setSelected(null); props.onPartyNavigate?.("/funds?tab=deposits&record_id=" + selected.entity_id); }}>查看押金记录</LocalActionButton>}
      {choices.length < 2 && selected.inventory_order_id && props.onPartyNavigate && can("order.read") && <LocalActionButton type="link"
        onView={() => { setSelected(null); setDetailOrder({ id: selected.inventory_order_id!, owner: dataOwnerKey }); }}>查看订单</LocalActionButton>}
      {contractNo && can("installment.read") && props.onPartyNavigate && (
        <p><Typography.Link onClick={() => {
          setSelected(null);
          props.onPartyNavigate?.(`/business/collections?filters=all&search=${encodeURIComponent(contractNo)}&exact_contract=1`);
        }}>查看分期合约</Typography.Link></p>
      )}
    </FeatureModal>}
  </>;
  const quickAction = (item: NotificationItem) => {
    const primary = actionsFor(item)[0];
    if (primary) return { label: primary.label, run: () => void openNotification(item, primary.run) };
    const label = isPendingAllocation(item) && actionLabel(item);
    return label ? { label, run: () => openRow(item) } : undefined;
  };
  return { actionLabel, openRow, quickAction, dialogs };
}
