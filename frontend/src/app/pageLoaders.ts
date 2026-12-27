import { sharedLoader } from "../shared/reload/moduleRecovery";

// 只共享模块加载函数，首屏不能静态引入登录后的页面组件。
export const pageLoaders = {
  workbench: sharedLoader(() => import("../workbench/WorkbenchPage").then(({ WorkbenchPage }) => ({ default: WorkbenchPage }))),
  business: sharedLoader(() => import("../business/OrdersPage").then(({ OrdersPage }) => ({ default: OrdersPage }))),
  customers: sharedLoader(() => import("../customers/CustomersPage").then(({ CustomersPage }) => ({ default: CustomersPage }))),
  funds: sharedLoader(() => import("../finance/FinancePage").then(({ FinancePage }) => ({ default: FinancePage }))),
  operations: sharedLoader(() => import("../operations/ReportsPage").then(({ ReportsPage }) => ({ default: ReportsPage }))),
  settings: sharedLoader(() => import("../settings/SettingsPage").then(({ SettingsPage }) => ({ default: SettingsPage }))),
  me: sharedLoader(() => import("@h5/app/MyPage").then(({ MyPage }) => ({ default: MyPage }))),
};
