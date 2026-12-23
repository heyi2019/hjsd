import { preloadablePage } from "../shared/reload/moduleRecovery";

export const InventoryPanel = preloadablePage(() => import("./inventory/InventoryPanel")
  .then(({ InventoryPanel }) => ({ default: InventoryPanel })));
export const OrdersLedgerPanel = preloadablePage(() => import("./orders/ledger/OrdersLedgerPanel")
  .then(({ OrdersLedgerPanel }) => ({ default: OrdersLedgerPanel })));
export const InstallmentsPanel = preloadablePage(() => import("./installments/InstallmentsPanel")
  .then(({ InstallmentsPanel }) => ({ default: InstallmentsPanel })));
