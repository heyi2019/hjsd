import { DesktopOrderDetailContext } from "../DesktopOrderDetail";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { Descriptions, Input } from "antd";
import { useContext, useMemo } from "react";
import type { AccountExecutionDetail, AccountExecutionEvent, AccountExecutionOrder } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import type { EmployeeOption } from "@/shared/api/types/org";
import { currentDevUser } from "@/shared/api/client";
import type { OrderDraft } from "../editing/editor-types";
import { DeliverySubSection } from "./OrderDetailDeliveryFields";
import { OrderDetailDescriptions } from "../OrderDetailDescriptions";
import { OrderDetailSection, type OrderEventDraft, type OrderDetailMeta } from "../OrderDetail.shared";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";

const SALE_SCOPES: Record<string, string> = { HS: "SALEREC", TH: "SALETH", DG: "SALEDG" };

export function saleFormScope(order: AccountExecutionOrder | undefined) {
  return order ? SALE_SCOPES[order.order_type] ?? order.order_type : undefined;
}

export function findCurrentSaleEvent(order: AccountExecutionOrder | undefined): AccountExecutionEvent | undefined {
  return order?.latest_sale_event_id == null ? undefined : order.events.find((event) => event.id === order.latest_sale_event_id && event.event_type === "SELL");
}

/** 板块2：交付信息（买号交付、卖号交付）。两侧统一呈现字段表格；编辑态沿用 DELIVER 自定义字段表单。 */
export function OrderDetailDeliverySection({
  meta,
  editing,
  detail,
  account,
  employees,
  orderDrafts,
  onOrderExtraChange,
  onOrderEdit,
  onProfileChange,
  operatorUsername = currentDevUser(),
  eventDrafts,
  onEventEdit,
}: {
  meta: OrderDetailMeta;
  editing?: boolean;
  detail?: AccountExecutionDetail | null;
  account?: Account | null;
  employees?: EmployeeOption[];
  orderDrafts?: Record<number, OrderDraft>;
  onOrderExtraChange?: (orderId: number, key: string, value: unknown) => void;
  onOrderEdit?: (orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) => void;
  onProfileChange?: (changes: Partial<Account>) => void;
  operatorUsername?: string;
  eventDrafts?: Record<number, OrderEventDraft>;
  onEventEdit?: (event: AccountExecutionEvent, changes: { form_extra?: Record<string, unknown> }) => void;
}) {
  const expanded = useContext(DesktopOrderDetailContext);
  const mobile = useH5Viewport();
  const creationOrder = useMemo(
    () => detail?.orders.find((order) => order.order_no === meta.sourceOrderNo),
    [detail, meta.sourceOrderNo],
  );
  const sellOrder = useMemo(
    () => detail?.orders.find((order) => order.latest_sale_event_id != null),
    [detail],
  );
  const sellEvent = useMemo(() => findCurrentSaleEvent(sellOrder), [sellOrder]);
  const saleScope = saleFormScope(sellOrder);

  const compact = mobile && !editing;
  const shared = { account, employees, editing, operatorUsername, onProfileChange, hasSale: Boolean(sellOrder) };
  return (
    <OrderDetailSection className="order-detail__section--delivery" title="交付信息" mobileLazy={!editing}>
      <div className="order-detail__meta">
        {compact && <span className="order-detail__delivery-empty">暂无交付信息</span>}
        <DeliverySubSection {...shared} title="买号交付" direction="BUY"
          orderType={creationOrder?.order_type} order={creationOrder}
          draft={editing && creationOrder ? orderDrafts?.[creationOrder.order_id] : undefined}
          onExtraChange={(key, value) => creationOrder && onOrderExtraChange?.(creationOrder.order_id, key, value)}
        />
        {((!editing && !expanded) || sellOrder) && <DeliverySubSection {...shared} title="卖号交付" direction="SELL"
          orderType={saleScope} order={sellOrder} saleEvent={sellEvent}
          draft={editing && sellOrder ? orderDrafts?.[sellOrder.order_id] : undefined}
          saleEventDraft={editing && sellEvent ? eventDrafts?.[sellEvent.id] : undefined}
          onSaleEventExtraChange={(key, value) => {
            if (!sellEvent) return;
            const extra = eventDrafts?.[sellEvent.id]?.form_extra ?? sellEvent.form_extra ?? {};
            onEventEdit?.(sellEvent, { form_extra: { ...extra, [key]: value } });
          }}
          onExtraChange={(key, value) => sellOrder && onOrderExtraChange?.(sellOrder.order_id, `sell_${key}`, value)}
        />}
        {compact ? <H5DetailFields fields={creationOrder?.note
          ? [{ key: "note", label: "订单备注", value: creationOrder.note, wide: true }] : []} /> : creationOrder ? (
          <OrderDetailDescriptions columns={1}>
            <Descriptions.Item label="订单备注">
              {editing ? <Input
                placeholder={expanded ? "请输入订单备注" : undefined}
                aria-label="编辑订单备注"
                suffix={expanded ? <CopyableValue inline buttonOnly label="订单备注" value={orderDrafts?.[creationOrder.order_id]?.note ?? creationOrder.note ?? ""} /> : undefined}
                value={orderDrafts?.[creationOrder.order_id]?.note ?? creationOrder.note ?? ""}
                onChange={(event) => onOrderEdit?.(creationOrder.order_id, { note: event.target.value })}
              /> : expanded && creationOrder.note ? <CopyableValue inline label="订单备注" value={creationOrder.note} /> : creationOrder.note || "-"}
            </Descriptions.Item>
          </OrderDetailDescriptions>
        ) : null}
      </div>
    </OrderDetailSection>
  );
}
