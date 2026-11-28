import { consignmentOperation } from "./consignment";
import { offsaleOperation } from "./offsale";
import type { OrderOperationContext, OrderOperationItem } from "./types";

export const DESCRIPTION_OPERATION: OrderOperationItem = { key: "description", label: "描述" };
export const IMAGES_OPERATION: OrderOperationItem = { key: "images", label: "作图" };

export function orderOperationItems(context: OrderOperationContext): OrderOperationItem[] {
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

export { OrderConsignmentModal } from "./consignment";
export { CONSIGNMENT_OPERATION } from "./consignment";
export { OrderPlatformOffsaleModal, consignmentRecords } from "./offsale";
export { OFFSALE_OPERATION } from "./offsale";
export { OrderProfileModal } from "./profile-modal";
export type { ActiveConsignment } from "./offsale";
export type { OrderProfileTarget } from "./profile-modal";
export type { OrderOperationContext, OrderOperationItem, OrderOperationKey } from "./types";
