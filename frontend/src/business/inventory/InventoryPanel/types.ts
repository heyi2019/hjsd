import type { Account } from "../../../shared/api/types/accounts";
import type { Order } from "../../../shared/api/types/orders";

/** 库存中心的行模型：订单是主实体，账号只作为库存动作与详情编辑的关联对象。 */
export type InventoryOrderRow = Order & {
  account: Account;
  inventory_type: string | null;
};

export function inventoryRowKey(orderId: number, accountId: number): string {
  return `${orderId}:${accountId}`;
}

export function inventoryTypeOfOrder(order: Pick<Order, "business_type">, account?: Pick<Account, "inventory_type"> | null) {
  return account?.inventory_type ?? order.business_type ?? null;
}

export function mergeInventoryAccount(row: Order, account: Account): InventoryOrderRow {
  return {
    ...row,
    account,
    stock_no: account.stock_no,
    account_game_type: account.game_type,
    account_game_type_label: row.account_game_type === account.game_type ? row.account_game_type_label : null,
    account_game_account: account.game_account,
    account_channel_region: account.channel_region,
    account_business_mode: account.business_mode,
    account_status: account.status,
    inventory_entry_at: account.inventory_entry_at,
    inventory_operator: account.inventory_operator,
    cost_amount: account.actual_cost ?? null,
    inventory_type: inventoryTypeOfOrder(row, account),
  };
}
