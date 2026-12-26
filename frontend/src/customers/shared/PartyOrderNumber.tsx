import { useRef, useState } from "react";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { useSession } from "@/shared/state/session";
import { PermissionButton } from "@/shared/ui";

type OrderReference = { order_id: number; order_no?: string | null };

/** 档案保持打开，订单有变动时，关闭订单后同步刷新档案和列表。 */
export function PartyOrderNumber({ order, refresh, refreshList }: {
  order: OrderReference;
  refresh: () => Promise<void>;
  refreshList: () => Promise<void>;
}) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const changed = useRef(false);
  if (!order.order_no || !order.order_id || !can("order.read")) return order.order_no || "—";
  return <>
    <PermissionButton permission="order.read" type="link" size="small" aria-haspopup="dialog"
      onClick={event => { event.stopPropagation(); setOpen(true); }}>
      {order.order_no}
    </PermissionButton>
    {open && <OrderDetailDialog orderId={order.order_id} onChanged={() => { changed.current = true; }}
      onClose={() => {
        setOpen(false);
        if (changed.current) {
          changed.current = false;
          void Promise.all([refresh(), refreshList()]);
        }
      }} />}
  </>;
}
