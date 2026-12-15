import type { Order } from "@/shared/api/types/orders";
import { getLedgerProfit } from "@/business/orders/helpers";
import { StatusTag } from "@/shared/ui/StatusTag";
import { MoneyText } from "@/shared/ui/MoneyText";
import { INSTALLMENT_STATUS_LABEL } from "@/shared/lib/labels";

function amount(value: string | null | undefined) {
  return value?.trim() ? <strong className="orders-h5-row__amount"><MoneyText value={value} yuan /></strong> : "—";
}

export function H5OrderSummary({ order, visible, statusLabel }: {
  order: Order;
  visible: ReadonlySet<string>;
  statusLabel?: string;
}) {
  const profit = getLedgerProfit(order);
  switch (order.status) {
    case "COMPLETED":
      return <>
        {visible.has("sale_amount") && <span>售出金额 {amount(order.sale_amount)}</span>}
        {visible.has("profit_base") && <span>利润 {amount(profit)}</span>}
      </>;
    case "INSTALLMENT": {
      const status = order.installment_display_status ?? "";
      const label = statusLabel ?? INSTALLMENT_STATUS_LABEL[status] ?? status;
      return <>
        {visible.has("sale_amount") && <span>售出金额 {amount(order.sale_amount)}</span>}
        <span>分期已收 {amount(order.installment_paid)}</span>
        {status && !["ACTIVE", "SETTLED", "CLOSED"].includes(status) && (
          <span aria-label={`合约状态：${label}`}><StatusTag status={status} label={label} /></span>
        )}
      </>;
    }
    case "ACTIVE":
    case "CANCELLED":
      if (order.status === "ACTIVE" && (order.order_type === "HS" || order.order_type === "TH")) {
        return <>
          {visible.has("inventory_entry_at") && <span>入库日期 {order.inventory_entry_at?.slice(0, 10) || "—"}</span>}
          {visible.has("cost_amount") && <span>成本 {amount(order.cost_amount)}</span>}
        </>;
      }
      if (order.status === "ACTIVE" && order.order_type !== "DG") return null;
      return <>
        <span>业务日期 {order.trade_date || "—"}</span>
        {order.status === "CANCELLED" && order.order_type === "DG" && profit !== null && visible.has("profit_base") && <span>利润 {amount(profit)}</span>}
        {visible.has("inventory_operator") && <span>业务负责人 {order.business_operator || "—"}</span>}
      </>;
    default:
      return null;
  }
}
