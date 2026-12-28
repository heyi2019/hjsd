import type { Order } from "@/shared/api/types/orders";
import { getLedgerProfit } from "@/business/orders/helpers";
import { formatDateTimeMinute, money } from "@/shared/lib/format";
import { hundredths } from "@/shared/lib/money";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import "./H5AccountSummary.css";

const soldKeys = ["order_no", "cost_amount", "profit_base", "sale_operator"];
export const inventorySummaryKeys = ["order_no", "cost_amount", "inventory_operator", "inventory_entry_at"];

export function accountSummaryKeys(order?: Order | null) {
  // 退款回库后可能仍有历史售出记录，优先看当前账号状态。
  const sold = order?.account_status === "SOLD" ||
    (order?.account_status !== "WAITING" && !!order?.sale_at && order.status !== "CANCELLED");
  return sold ? soldKeys : inventorySummaryKeys;
}

export function H5AccountSummary({ order, number, cost, visible, operator, entryAt, sold }: {
  order: Order | null;
  number: string;
  cost?: string | null;
  visible?: ReadonlySet<string>;
  operator?: string | null;
  entryAt?: string | null;
  sold?: boolean;
}) {
  const show = (key: string) => !visible || visible.has(key);
  const keys = sold == null ? accountSummaryKeys(order) : sold ? soldKeys : inventorySummaryKeys;
  const pickup = keys === inventorySummaryKeys;
  const person = order?.business_operator || operator || order?.inventory_operator;
  const time = order?.inventory_entry_at || entryAt;
  const profit = !pickup && order && show("profit_base") ? getLedgerProfit(order) : null;
  const cents = profit == null ? null : hundredths(profit);
  const sign = cents == null || cents === 0n ? "" : cents > 0n ? "+" : "-";
  if (!keys.some(show)) return null;
  return <div className="h5-account-summary" aria-label="订单摘要" role="group">
    {show("order_no") && <div><span>订单编号</span><strong>{visible && number ? <CopyableValue inline label="订单号" value={number} /> : number || "—"}</strong></div>}
    {show("cost_amount") && <div><span>账号成本</span><strong>{cost == null ? "—" : `¥${money(cost)}`}</strong></div>}
    {pickup ? <>
      {show("inventory_operator") && <div><span>提号人</span><strong>{person && person !== "-" ? person : "—"}</strong></div>}
      {show("inventory_entry_at") && <div><span>提号时间</span><strong>{time ? <time dateTime={time} title={formatDateTimeMinute(time)}>{formatDateTimeMinute(time).slice(5)}</time> : "—"}</strong></div>}
    </> : <>
      {show("profit_base") && <div><span>利润</span><strong data-profit-sign={sign}>{cents == null ? "—" : `${sign}¥${money(profit).replace(/^-/, "")}`}</strong></div>}
      {show("sale_operator") && <div><span>售出操作人</span><strong>{order?.sale_operator?.trim() || "—"}</strong></div>}
    </>}
  </div>;
}
