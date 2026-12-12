import { useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import type { Order } from "../../../shared/api/types/orders";
import { PartyLinkModal } from "../../../shared/forms/party-input/PartyLinkModal";
import { PermissionButton } from "../../../shared/ui";
import { missingOrderCustomerRole } from "../../shared/order_detail/OrderDetail.shared";

export function OrderPartyLink({ order, onSaved }: { order: Order; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const role = order.order_type === "TH" && order.supplier_linked === false ? "PEER" : missingOrderCustomerRole(order);
  if (!role) return null;
  const label = role === "PEER" ? "供货方" : "客户";
  return <span onClick={(event) => event.stopPropagation()}>
    <span>待关联{label === "供货方" ? "供货方" : ""}</span><PermissionButton permission="order.update" type="link" size="small" aria-label={`补关联${label} ${order.order_no}`} onClick={() => setOpen(true)}>补{label}</PermissionButton>
    {open && <PartyLinkModal key={`${order.id}:${role}`} label={label} orderNo={order.order_no}
      save={(id) => role === "PEER" ? ordersApi.addCounterpartyRole(order.id, id) : ordersApi.addCustomerRole(order.id, id, role)}
      onClose={() => setOpen(false)} onSaved={onSaved} />}
  </span>;
}
