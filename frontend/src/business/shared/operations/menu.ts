import { consignmentOperation } from "./consignment/consignment";
import { offsaleOperation } from "./offsale/offsale";
import type { OrderOperationContext, OrderOperationItem } from "./types";

const DESCRIPTION_OPERATION: OrderOperationItem = { key: "description", label: "描述" };
const IMAGES_OPERATION: OrderOperationItem = { key: "images", label: "作图" };

function orderOperationItems(context: OrderOperationContext): OrderOperationItem[] {
  const items = [consignmentOperation, offsaleOperation]
    .map((build) => build(context))
    .filter((item): item is OrderOperationItem => item !== null);
  if (context.row.status !== "SOLD") items.push(DESCRIPTION_OPERATION, IMAGES_OPERATION);
  return items;
}

/** 两个业务入口共用同一份可执行运营菜单；不可执行动作直接隐藏。 */
export function orderOperationMenuItems(
  context: OrderOperationContext,
  options: { allowProfileAfterSold?: boolean } = {},
) {
  const items = orderOperationItems(context);
  if (options.allowProfileAfterSold && context.row.status === "SOLD") {
    return [DESCRIPTION_OPERATION, IMAGES_OPERATION];
  }
  return items;
}

export function authorizedOrderOperationItems(items: OrderOperationItem[], can: (permission: string) => boolean) {
  if (!can("order.event.post")) return [];
  return items.filter((item) => item.key === "consignment" || can("order.update"));
}
