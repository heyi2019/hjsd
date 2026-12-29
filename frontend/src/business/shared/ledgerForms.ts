import { lazyForm } from "@/shared/ui/LazyForm";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { preloadSaleFields } from "./sale/SaleEntry";

export const CashflowModal = lazyForm(() => import("@/finance/cashflow/CashflowModal").then(module => module.CashflowModal));
export const InventoryRebateModal = lazyForm(() => import("./rebate/RebateModal").then(module => module.InventoryRebateModal));
export const OrderProfileModal = lazyForm(() => import("./operations/profile-modal").then(module => module.OrderProfileModal));
export const OrderPlatformOffsaleModal = lazyForm(() => import("./operations/offsale/offsale-modal").then(module => module.OrderPlatformOffsaleModal));
export const OrderConsignmentModal = lazyForm(() => import("./operations/consignment/OrderConsignmentModal").then(module => module.OrderConsignmentModal));

// 仅在指向按钮或打开菜单时准备可用表单。订单、返点明细与收支流水仍在确认具体动作后读取。
export function prepareLedgerForm(action: string, orderType: string) {
  if (action === "sale") return preloadSaleFields(orderType);
  if (action !== "rebate" && action !== "cashflow") return;
  const scope = action === "rebate" ? "INVREBATE" : "REFUND";
  void (action === "rebate" ? InventoryRebateModal : CashflowModal).preload();
  void Promise.allSettled([orderFormFieldsApi.list(scope, true), orderFormFieldsApi.listSectionLabels(scope)]);
}
