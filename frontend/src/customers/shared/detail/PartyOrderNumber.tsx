import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { openOrderDetail, type OrderDetailRead } from "@/business/shared/order_detail/orderDetailRead";
import { useRef, useState } from "react";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui";

type OrderReference = { order_id: number; order_no?: string | null; trade_date?: string | null };

/** 档案保持打开，订单有变动时，关闭订单后同步刷新档案和列表。 */
export function PartyOrderNumber({ order, refresh, refreshList }: {
  order: OrderReference;
  refresh: () => Promise<void>;
  refreshList: () => Promise<void>;
}) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [read, setRead] = useState<OrderDetailRead | null>(null);
  const changed = useRef(false);
  if (!order.order_no || !order.order_id || !can("order.read")) return order.order_no || "—";
  return <>
    <PermissionButton permission="order.read" type="link" size="small" aria-haspopup="dialog"
      onClick={event => {
        event.stopPropagation();
        const sourcePreview = order.trade_date && order.order_no
          ? { number: order.order_no, tradeDate: order.trade_date } : undefined;
        openOrderDetail(order.order_id, next => setRead({ ...next, sourcePreview }), mobile);
      }}>
      {order.order_no}
    </PermissionButton>
    {read?.orderId === order.order_id && <OrderDetailDialog initialRead={read} orderId={order.order_id} onChanged={() => { changed.current = true; }}
      onClose={() => {
        setRead(null);
        if (changed.current) {
          changed.current = false;
          void Promise.all([refresh(), refreshList()]);
        }
      }} />}
  </>;
}
