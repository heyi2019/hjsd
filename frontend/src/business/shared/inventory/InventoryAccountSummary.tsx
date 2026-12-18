import type { Account } from "../../../shared/api/types/accounts";
import type { Order } from "../../../shared/api/types/orders";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { MoneyText } from "../../../shared/ui";
import "./InventoryAccountSummary.css";

/** 库存账号操作弹窗共用的左侧紧凑业务摘要。 */
export function InventoryAccountSummary(props: { account?: Account | null; order?: Order | null; orderNo?: string; yuan?: boolean }) {
  const { gameLabel } = useGameReferences();
  const gameType = props.order?.account_game_type ?? props.account?.game_type;
  return <div className="inventory-account-summary inventory-account-summary--with-cost" aria-label="账号操作摘要">
    <div><span>订单编号</span><strong>{props.orderNo ?? props.order?.order_no ?? props.account?.source_order_no ?? "提交后生成"}</strong></div>
    <div><span>游戏类型</span><strong>{gameType ? gameLabel(gameType) : props.order?.account_game_type_label ?? "未填写"}</strong></div>
    <div><span>游戏账号</span><strong>{props.order?.account_game_account ?? props.account?.game_account ?? "未填写"}</strong></div>
    <div><span>成本</span><strong><MoneyText yuan={props.yuan} value={props.order ? props.order.cost_amount ?? null : props.account?.cost_amount ?? null} /></strong></div>
  </div>;
}
