import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Order } from "../../../shared/api/types/orders";

export function mergeLedgerOrderWithDetail(order: Order, detail: Pick<AccountExecutionDetail, "account">): Order {
  const { account } = detail;
  return {
    ...order,
    account_game_type: account.game_type ?? order.account_game_type,
    account_game_account: account.game_account ?? order.account_game_account,
    account_status: account.status ?? order.account_status,
    inventory_entry_at: account.inventory_entry_at ?? order.inventory_entry_at,
    cost_amount: account.cost_amount ?? order.cost_amount,
    stock_no: account.stock_no ?? order.stock_no,
  };
}
