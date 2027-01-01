import type { NotificationItem } from "@/shared/api/types/common";
import type { useSession } from "@/shared/state/session";
import type { NotificationCategory } from "@/shared/api/notifications.api";

export function notificationCategories(can: ReturnType<typeof useSession>["can"], mobile: boolean, role: string) {
  const canCheckProof = can("finance.read") && can("reconciliation.read")
    && (can("reconciliation.resolve") || (role === "operator" && can("notification.read")))
    && (can("cashflow.read") || can("cashflow.read.studio"));
  const tabs: { key: NotificationCategory; label: string; allowed: boolean }[] = [
    { key: "latest", label: "最新消息", allowed: true },
    { key: "sale", label: "售出消息", allowed: can("notification.profit") },
    { key: "inventory", label: "库存消息", allowed: can("inventory.read") },
    { key: "contract", label: "合约消息", allowed: can("installment.read") },
    { key: "funds", label: "资金消息", allowed: can("cashflow.read") || can("cashflow.read.studio") || can("deposit.read") || can("deposit.read.studio") },
  ];
  const categories = tabs.filter(tab => tab.allowed).map(({ key, label }) => ({
    key, label: mobile ? label.replace(/消息$/, "") : label,
  }));
  return { categories, canCheckProof };
}

export function isCombinedInbox(category: NotificationCategory) {
  return category === "latest" || category === "todo";
}

export function matchesTodoTab(item: NotificationItem, tab: NotificationCategory) {
  const type = item.notification_type;
  switch (tab) {
    case "sale": return type === "PROFIT_PENDING" || type === "PROFIT_ALLOCATED" || type === "PROFIT_REMOVED";
    case "inventory": return type === "INVENTORY_AGING";
    case "contract": return type === "INSTALLMENT_DUE" || type === "INSTALLMENT_OVERDUE"
      || type === "INSTALLMENT_FOLLOWUP" || type === "INSTALLMENT_MISSED";
    case "funds": return type === "DEPOSIT_OUTSTANDING" || type === "PROOF_NOTIFY";
    default: return true;
  }
}

export function isPendingAllocation(item: NotificationItem) {
  return !item.completed_label && item.notification_type === "PROFIT_PENDING" && item.entity_type === "order";
}

export function isProfitNotification(item: NotificationItem) {
  return item.entity_type === "order" && (item.notification_type === "PROFIT_PENDING" || item.notification_type === "PROFIT_ALLOCATED");
}
