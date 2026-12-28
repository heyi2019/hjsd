import { lazyForm } from "@/shared/ui/LazyForm";

export const CashflowModal = lazyForm(() => import("@/finance/cashflow/CashflowModal").then(module => module.CashflowModal));
export const InventoryRebateModal = lazyForm(() => import("./rebate/RebateModal").then(module => module.InventoryRebateModal));
export const OrderProfileModal = lazyForm(() => import("./operations/profile-modal").then(module => module.OrderProfileModal));
export const OrderPlatformOffsaleModal = lazyForm(() => import("./operations/offsale/offsale-modal").then(module => module.OrderPlatformOffsaleModal));
export const OrderConsignmentModal = lazyForm(() => import("./operations/consignment/OrderConsignmentModal").then(module => module.OrderConsignmentModal));
