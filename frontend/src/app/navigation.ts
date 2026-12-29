import { BarChartOutlined, FileTextOutlined, HomeOutlined, SettingOutlined, TeamOutlined, WalletOutlined } from "@ant-design/icons";
import { createElement } from "react";
import type { Permission } from "../shared/state/session";

function page<Key extends string>(key: Key, label: string, requiredPermission?: Permission) {
  return { key, label, requiredPermission };
}

const workbench = page("workbench", "工作台");
const business = page("business", "业务中心");
const customers = page("customers", "客户中心");
const funds = page("funds", "资金中心");

/** 资金明细和押金也供业务页面引用，保留员工原有的资金中心入口边界。 */
export function visibleFundsTabs(can: (code: string) => boolean) {
  const tabs: string[] = [];
  if (can("finance.overview.read")) tabs.push("overview");
  if (can("finance.center") && (can("cashflow.read") || can("cashflow.read.studio"))) tabs.push("cashflows");
  if (can("studio.read")) tabs.push("studio-operations");
  if (can("studio.invest") || can("studio.withdraw") || canReadCapitalFlows(can)) tabs.push("capital");
  if (can("payroll.read")) tabs.push("payroll");
  if (can("finance.center") && (can("deposit.read") || can("deposit.read.studio"))) tabs.push("deposits");
  if (can("reconciliation.read")) tabs.push("reconciliations");
  return tabs;
}

export function canReadCapitalFlows(can: (code: string) => boolean) {
  return can("investment.read") && can("cashflow.read.studio");
}

export function canAccessOperations(can: (code: string) => boolean) {
  return can("report.read") || can("investment.read") || (can("finance.read") &&
    ["report.pnl.read", "report.profit.read", "report.performance.read"].some(code => can(code)));
}

const operations = page("operations", "经营中心");
const settings = page("settings", "设置");
const me = page("me", "我的");

export const desktopNavigation = [
  { ...workbench, icon: createElement(HomeOutlined) },
  { ...business, icon: createElement(FileTextOutlined) },
  { ...customers, icon: createElement(TeamOutlined) },
  { ...funds, icon: createElement(WalletOutlined) },
  { ...operations, icon: createElement(BarChartOutlined) },
  { ...settings, icon: createElement(SettingOutlined) },
];

/** 「我的」是手机专属入口，也参与路由匹配。 */
export const navigation = [...desktopNavigation, me];

/** 数组顺序即显示、键盘及读屏顺序。权限与完整页面登记共用。 */
export const mobileNavigation = [
  { ...business, label: "业务" },
  { ...customers, label: "客户" },
  workbench,
  { ...funds, label: "资金" },
  me,
];

export type MobileNavKey = (typeof mobileNavigation)[number]["key"];

export function visibleNavigation(mobile: boolean, can: (code: string) => boolean) {
  return (mobile ? mobileNavigation : desktopNavigation)
    .filter(({ key }) => import.meta.env.MODE !== "guest" || key !== "settings")
    .filter(({ key, requiredPermission }) => key === "operations" ? canAccessOperations(can) : key === "funds" ? visibleFundsTabs(can).length > 0 : !requiredPermission || can(requiredPermission));
}
