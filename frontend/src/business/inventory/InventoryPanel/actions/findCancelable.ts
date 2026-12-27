import { latestPostedEvent } from "@/business/shared/cancellation/cancellationEvents";
import { compareMoney } from "@/shared/lib/money";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";

export function findCancelableBuy(detail: AccountExecutionDetail, orderId = detail.account?.source_order_id) {
  const order = detail.orders.find((item) => item.order_id === orderId);
  if (!order) return null;
  const latest = latestPostedEvent(order.events, "BUY");
  if (!latest || compareMoney(latest.cancellable_amount, "0") !== 1) return null;
  return {
    orderId: order.order_id,
    eventId: latest.id,
    amount: latest.cancellable_amount,
    portion: latest.portion,
    poolId: latest.pool_id ?? undefined,
  };
}
