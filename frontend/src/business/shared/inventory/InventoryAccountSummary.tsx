import { RegistrationSummary } from "@/shared/ui/modals/desktop/RegistrationSummary";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useContext } from "react";
import { BusinessRegistrationSection, H5FormCardsContext } from "@/shared/ui/modals/BusinessRegistrationForm";
import { H5GameAccountIcon } from "@h5/business/shared/H5OrderIcons";
import "@h5/business/shared/H5OrderRegistration.css";
import type { Account } from "../../../shared/api/types/accounts";
import type { Order } from "../../../shared/api/types/orders";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { MoneyText } from "../../../shared/ui";
import "@h5/business/shared/order_detail/H5AccountSummary.css";

/** 库存账号操作弹窗共用的左侧紧凑业务摘要。 */
export function InventoryAccountSummary(props: { account?: Account | null; order?: Order | null; orderNo?: string; showYuan?: boolean; orderInTitle?: boolean; metric?: { label: string; value: string | null } }) {
  const cards = useContext(H5FormCardsContext);
  const { gameLabel } = useGameReferences();
  const gameType = props.order?.account_game_type ?? props.account?.game_type;
  const mobile = useH5Viewport();
  const orderNo = props.orderNo ?? props.order?.order_no ?? props.account?.source_order_no ?? "提交后生成";
  const game = gameType ? gameLabel(gameType) : props.order?.account_game_type_label ?? "未填写";
  const account = props.order?.account_game_account ?? props.account?.game_account ?? "未填写";
  // 库存列表返回实际成本，显式空值保留为空。旧版账号摘要可能没有该字段。
  const accountCost = props.account && "actual_cost" in props.account ? props.account.actual_cost : props.account?.cost_amount;
  const cost = <MoneyText yuan={!mobile || cards || props.showYuan || Boolean(props.metric)}
    value={props.order ? props.order.cost_amount ?? null : accountCost ?? null} />;
  const metric = props.metric && <MoneyText yuan value={props.metric.value} emptyText="—" />;
  if (!mobile) return <RegistrationSummary label="账号操作摘要" items={[
    !props.orderInTitle && { label: "订单编号", icon: "number", value: orderNo },
    { label: "游戏类型", icon: <H5GameAccountIcon />, value: game },
    { label: "游戏账号", icon: "person", value: account },
    { label: "成本", icon: "cost", value: cost },
    !!props.metric && { label: props.metric.label, icon: "balance", value: metric, emphasis: true },
  ]} />;
  const summary = <div className="inventory-account-summary h5-account-summary" aria-label="账号操作摘要">
    <div><span>订单编号</span><strong>{orderNo}</strong></div>
    <div><span>账号成本</span><strong>{cost}</strong></div>
    <div><span>游戏类型</span><strong>{game}</strong></div>
    <div><span>游戏账号</span><strong>{account}</strong></div>
    {props.metric && <div><span>{props.metric.label}</span><strong>{metric}</strong></div>}
  </div>;
  return cards ? <BusinessRegistrationSection title="账号摘要" h5Icon={<H5GameAccountIcon />} className="h5-inventory-summary">
    {summary}
  </BusinessRegistrationSection> : summary;
}
