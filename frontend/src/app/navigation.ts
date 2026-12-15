import { BarChartOutlined, FileTextOutlined, HomeOutlined, SettingOutlined, TeamOutlined, WalletOutlined } from "@ant-design/icons";
import { createElement } from "react";
import type { Permission } from "../shared/state/session";

function page<Key extends string>(key: Key, label: string, requiredPermission?: Permission) {
  return { key, label, requiredPermission };
}

const workbench = page("workbench", "工作台");
const business = page("business", "业务中心");
const customers = page("customers", "客户中心");
const funds = page("funds", "资金中心", "finance.read");
const operations = page("operations", "经营中心", "report.read");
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
