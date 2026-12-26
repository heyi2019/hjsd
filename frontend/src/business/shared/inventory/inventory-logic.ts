import type { Account } from "@/shared/api/types/accounts";
import type { Order } from "@/shared/api/types/orders";

export function inventoryTypeOfOrder(order: Pick<Order, "business_type">, account?: Pick<Account, "inventory_type"> | null) {
  return account?.inventory_type ?? order.business_type ?? null;
}

const EDITABLE_ACCOUNT_TYPES = new Set(["RECOVERY", "PICKUP", "CONSIGNMENT"]);

/** 可编辑/更多操作适用范围：三类业务类型。 */
export function isEditableAccountType(inventoryType?: string | null): boolean {
  return inventoryType == null || EDITABLE_ACCOUNT_TYPES.has(inventoryType);
}

/** 库龄档位 → 标签色：阈值（7/30 天）与天数都由后端下发，此处只做展示映射。 */
export const INVENTORY_AGE_COLOR: Record<string, "green" | "orange" | "red"> = {
  NORMAL: "green",
  WARNING: "orange",
  OVERDUE: "red",
};
