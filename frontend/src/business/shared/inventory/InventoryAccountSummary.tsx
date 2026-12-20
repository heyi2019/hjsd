import { useContext } from "react";
import { BusinessRegistrationSection, H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { H5GameAccountIcon } from "@h5/business/shared/H5OrderIcons";
import "@h5/business/shared/H5OrderRegistration.css";
import type { Account } from "../../../shared/api/types/accounts";
import type { Order } from "../../../shared/api/types/orders";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { MoneyText } from "../../../shared/ui";
import "./InventoryAccountSummary.css";

/** 库存账号操作弹窗共用的左侧紧凑业务摘要。 */
export function InventoryAccountSummary(props: { account?: Account | null; order?: Order | null; orderNo?: string; showYuan?: boolean; metric?: { label: string; value: string | null } }) {
  const cards = useContext(H5FormCardsContext);
  const { gameLabel } = useGameReferences();
  const gameType = props.order?.account_game_type ?? props.account?.game_type;
  const summary = <div className="inventory-account-summary inventory-account-summary--with-cost" aria-label="账号操作摘要">
    <div><span>订单编号</span><strong>{props.orderNo ?? props.order?.order_no ?? props.account?.source_order_no ?? "提交后生成"}</strong></div>
    <div><span>游戏类型</span><strong>{gameType ? gameLabel(gameType) : props.order?.account_game_type_label ?? "未填写"}</strong></div>
    <div><span>游戏账号</span><strong>{props.order?.account_game_account ?? props.account?.game_account ?? "未填写"}</strong></div>
    <div><span>成本</span><strong><MoneyText yuan={cards || props.showYuan || Boolean(props.metric)} value={props.order ? props.order.cost_amount ?? null : props.account?.cost_amount ?? null} /></strong></div>
    {props.metric && <div><span>{props.metric.label}</span><strong><MoneyText yuan value={props.metric.value} emptyText="—" /></strong></div>}
  </div>;
  return cards ? <BusinessRegistrationSection title="账号摘要" h5Icon={<H5GameAccountIcon />} className="h5-inventory-summary">
    {summary}
  </BusinessRegistrationSection> : summary;
}
