export function canSellInventory(can: (permission: string) => boolean): boolean {
  return can("order.sale") && can("inventory.sale") && (can("order.event.post") || can("finance.order.event.post"));
}

export function canViewOrderAllocation(can: (permission: string) => boolean): boolean {
  return can("order.allocation.read") && can("order.read");
}

/** 库存与订单共用操作权限，单条记录的禁用状态仍由各自按钮判断。 */
export function canActOnInventory(can: (permission: string) => boolean): boolean {
  const canEdit = can("order.update");
  const canPost = can("order.event.post");
  return canSellInventory(can) || (can("inventory.cancel") && canPost) || (can("order.read") ? canEdit || canPost : canEdit && canPost);
}
