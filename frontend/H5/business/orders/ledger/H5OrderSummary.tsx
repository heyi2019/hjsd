import type { Order } from "@/shared/api/types/orders";
import { getLedgerProfit } from "@/business/orders/helpers";
import { hundredths } from "@/shared/lib/money";
import { H5CardAmount } from "@h5/shared/ui/H5CardList";

export function H5OrderSummary({ order, visible, compact }: {
  order: Order;
  compact: boolean;
  visible: ReadonlySet<string>;
}) {
  const profit = getLedgerProfit(order);
  const cents = profit ? hundredths(profit) ?? 0n : 0n;
  const profitAmount = visible.has("profit_base") && <H5CardAmount label="利润" value={profit}
    className={cents < 0n ? "orders-h5-row__loss" : cents > 0n ? "orders-h5-row__gain" : undefined} />;
  switch (order.status) {
    case "COMPLETED":
      return <>
        {!compact && visible.has("sale_amount") && <H5CardAmount label="售出金额" value={order.sale_amount} />}
        {profitAmount}
        {compact && visible.has("cost_amount") && <H5CardAmount label="成本" value={order.cost_amount} />}
      </>;
    case "INSTALLMENT":
      return <>
        {visible.has("sale_amount") && <H5CardAmount label="售出金额" value={order.sale_amount} />}
        {order.installment_paid != null && <H5CardAmount label="分期已收" value={order.installment_paid} />}
        {profit !== null && profitAmount}
      </>;
    case "ACTIVE":
    case "CANCELLED":
      if (order.status === "ACTIVE" && (order.order_type === "HS" || order.order_type === "TH")) {
        return <>
          {!compact && visible.has("inventory_entry_at") && <span>入库日期 {order.inventory_entry_at?.slice(0, 10) || "—"}</span>}
          {visible.has("cost_amount") && <H5CardAmount label="成本" value={order.cost_amount} />}
        </>;
      }
      if (order.status === "ACTIVE" && order.order_type !== "DG") return null;
      return <>
        <span>业务日期 {order.trade_date || "—"}</span>
        {order.status === "CANCELLED" && profit !== null && profitAmount}
        {visible.has("inventory_operator") && <span>业务负责人 {order.business_operator || "—"}</span>}
      </>;
    default:
      return null;
  }
}
