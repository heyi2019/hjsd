import { isActiveConsignmentListing } from "../consignment/consignment-logic";
import type { OrderOperationContext, OrderOperationItem } from "../types";

const OFFSALE_OPERATION: OrderOperationItem = {
  key: "offsale",
  label: "下架",
};

export function offsaleOperation(context: OrderOperationContext): OrderOperationItem | null {
  const canOffsale = context.row.status !== "SOLD" && context.row.status !== "VOID";
  const canSystemOffsale = context.row.inventory_type === "CONSIGNMENT" && canOffsale;
  const hasActiveConsignment = Boolean(context.detail?.orders.some(isActiveConsignmentListing));
  return canOffsale && (hasActiveConsignment || canSystemOffsale) ? OFFSALE_OPERATION : null;
}
