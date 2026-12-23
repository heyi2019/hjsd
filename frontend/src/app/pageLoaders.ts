// 预取与 React.lazy 共用同一份模块 Promise。失败时清空，允许恢复逻辑重试。
function sharedLoader<T>(load: () => Promise<T>) {
  let task: Promise<T> | undefined;
  return () => task ??= load().catch(error => {
    task = undefined;
    throw error;
  });
}

// 只共享模块加载函数，首屏不能静态引入登录后的页面组件。
export const pageLoaders = {
  business: sharedLoader(() => import("../business/OrdersPage").then(({ OrdersPage }) => ({ default: OrdersPage }))),
  customers: sharedLoader(() => import("../customers/CustomersPage").then(({ CustomersPage }) => ({ default: CustomersPage }))),
  funds: sharedLoader(() => import("../finance/FinancePage").then(({ FinancePage }) => ({ default: FinancePage }))),
  operations: sharedLoader(() => import("../operations/ReportsPage").then(({ ReportsPage }) => ({ default: ReportsPage }))),
  settings: sharedLoader(() => import("../settings/SettingsPage").then(({ SettingsPage }) => ({ default: SettingsPage }))),
  me: sharedLoader(() => import("@h5/app/MyPage").then(({ MyPage }) => ({ default: MyPage }))),
};

export const businessTabs = {
  inventory: sharedLoader(() => import("../business/inventory/InventoryPanel")),
  ledger: sharedLoader(() => import("../business/orders/ledger/OrdersLedgerPanel")),
  collections: sharedLoader(() => import("../business/installments/InstallmentsPanel")),
};
