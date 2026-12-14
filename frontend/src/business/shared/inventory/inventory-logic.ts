const EDITABLE_ACCOUNT_TYPES = new Set(["RECOVERY", "PICKUP", "CONSIGNMENT"]);

export function canSellInventory(can: (permission: string) => boolean): boolean {
  return can("order.create") && (can("order.event.post") || can("finance.order.event.post"));
}

/** 库存与订单共用操作权限，单条记录的禁用状态仍由各自按钮判断。 */
export function canActOnInventory(can: (permission: string) => boolean): boolean {
  return can("order.update") || can("order.event.post") || canSellInventory(can);
}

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
