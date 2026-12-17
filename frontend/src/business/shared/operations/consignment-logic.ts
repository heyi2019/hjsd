import type { AccountExecutionOrder } from "../../../shared/api/types/account-execution";
import { formatDateTimeMinute } from "../../../shared/lib/format";

/** 寄售记录：寄售是原订单上的 OPERATE 事件，不是单独的 DG 订单。 */
export type ConsignmentListing = {
  /** 同一订单可多次在同一平台上架，下架定位必须精确到该条运营事件。 */
  id: string;
  orderId: number;
  orderNo: string;
  eventId: number;
  platform: string;
  platformLabel?: string;
  price: number | string | null;
  listedAt: string;
  operator?: string;
};

export function availableConsignmentPlatforms<T extends { value: string }>(options: T[], listed: Array<{ platform: string }>): T[] {
  const unavailable = new Set(listed.map((item) => item.platform));
  return options.filter((option) => !unavailable.has(option.value));
}

/** 展示服务端返回的当前上架记录，未加载到状态时不推测。 */
type ListingOrder = Pick<AccountExecutionOrder, "order_id" | "order_no" | "active_consignments">
  & { events: Pick<AccountExecutionOrder["events"][number], "id" | "operator">[] };

export function activeConsignmentListings(order: ListingOrder): ConsignmentListing[] {
  return listingsFor(order, false);
}

export function editableConsignmentListings(order: AccountExecutionOrder) {
  return listingsFor(order, true);
}

function listingsFor<Event extends ListingOrder["events"][number]>(order: Omit<ListingOrder, "events"> & { events: Event[] }, includeEvent: boolean) {
  const events = order.active_consignments.length > 1 ? new Map<number, Event>() : null;
  if (events) {
    for (const event of order.events) {
      if (!events.has(event.id)) events.set(event.id, event);
    }
  }
  return order.active_consignments.map(item => {
    const event = events ? events.get(item.event_id) : order.events.find(row => row.id === item.event_id);
    return {
      id: `${order.order_id}:${item.event_id}:${item.platform}`,
      orderId: order.order_id,
      orderNo: order.order_no,
      eventId: item.event_id,
      platform: item.platform,
      ...(item.platform_label ? { platformLabel: item.platform_label } : {}),
      price: item.price,
      listedAt: formatDateTimeMinute(item.listed_at),
      operator: event?.operator || "-",
      ...(includeEvent ? { event } : {}),
    };
  });
}

export function consignmentListings(orders: ListingOrder[]): ConsignmentListing[] {
  return orders.flatMap(activeConsignmentListings);
}

/** 订单是否仍有当前寄售上架记录。 */
export function isActiveConsignmentListing(order: AccountExecutionOrder): boolean {
  return order.active_consignments.length > 0;
}
