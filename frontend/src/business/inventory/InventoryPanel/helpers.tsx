import { latestPostedEvent } from "@/business/shared/cancellation/cancellationEvents";
import { compareMoney } from "@/shared/lib/money";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import { orderOperationMenuItems } from "../../shared/operations/menu";
import type { InventoryOrderRow } from "./types";

export type InventoryActionKey = "void" | "description" | "images";

export function inventoryCellValue(value: string | null | undefined) {
  return value ? value : <span className="inventory-empty-cell">-</span>;
}

/** 运营菜单统一承载寄售上架、下架、描述和作图四个动作。 */
export function operationMenuItems(row: InventoryOrderRow, detail?: AccountExecutionDetail) {
  return orderOperationMenuItems({ row: row.account, detail });
}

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

