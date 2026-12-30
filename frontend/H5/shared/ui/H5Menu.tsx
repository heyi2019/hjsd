import { h5ParentState } from "./h5NavigationState";
import {
  ApartmentOutlined, AppstoreOutlined, AuditOutlined, BarChartOutlined, BellOutlined, BookOutlined, CalculatorOutlined,
  CalendarOutlined, ControlOutlined, EditOutlined, ExportOutlined, FileTextOutlined, FormOutlined,
  HistoryOutlined, HomeOutlined, IdcardOutlined, ImportOutlined, InteractionOutlined, LockOutlined, LogoutOutlined, OrderedListOutlined,
  PictureOutlined, RightOutlined, RobotOutlined, SafetyCertificateOutlined, SettingOutlined, ShopOutlined, SkinOutlined,
  SolutionOutlined, TableOutlined, TeamOutlined, UserOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";
import { useEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import "./H5Menu.css";

type MenuIcon = [typeof SettingOutlined, ("teal" | "amber" | "blue" | "muted" | "danger")?];

// 这里只维护图标和配色。菜单名称、顺序和可见权限由各页的注册表决定。
const menuIcons: Record<string, MenuIcon> = {
  account: [UserOutlined],
  username: [EditOutlined],
  password: [LockOutlined, "amber"],
  operations: [BarChartOutlined, "teal"],
  settings: [SettingOutlined, "muted"],
  logout: [LogoutOutlined, "danger"],
  "business-dictionary": [BookOutlined],
  "config-center": [ControlOutlined, "teal"],
  "game-knowledge": [PictureOutlined],
  "ai-configuration": [RobotOutlined, "blue"],
  "order-import": [ImportOutlined, "amber"],
  organization: [ApartmentOutlined],
  users: [UserOutlined],
  teams: [TeamOutlined, "teal"],
  roles: [SafetyCertificateOutlined, "teal"],
  audit: [AuditOutlined],
  appearance: [SkinOutlined, "amber"],
  "version-history": [HistoryOutlined],
  FIELD: [FormOutlined],
  MASTER: [AppstoreOutlined, "teal"],
  BUSINESS: [SafetyCertificateOutlined, "blue"],
  SEQUENCE: [OrderedListOutlined, "amber"],
  PREFERENCES: [SettingOutlined],
  "form-fields": [FormOutlined],
  "list-columns": [TableOutlined, "blue"],
  "order-types": [AppstoreOutlined],
  pools: [WalletOutlined, "teal"],
  "game-types": [PictureOutlined, "blue"],
  "intermediary-platforms": [ShopOutlined, "amber"],
  "customer-profile": [IdcardOutlined],
  "counterparty-profile": [TeamOutlined, "teal"],
  "studio-expense-items": [CalculatorOutlined],
  "business-period": [CalendarOutlined],
  "company-profit": [CalculatorOutlined, "teal"],
  sequences: [OrderedListOutlined, "amber"],
  "business-reminders": [BellOutlined, "amber"],
  "inventory-alerts": [WarningOutlined, "amber"],
  "workbench-layout": [HomeOutlined],
  "workbench-schedule": [PictureOutlined],
  "import-template": [ImportOutlined],
  "export-template": [ExportOutlined, "teal"],
  automation: [InteractionOutlined, "blue"],
  "interface-copy": [EditOutlined],
  "audit-display": [FileTextOutlined],
};

export function H5Menu({ label, children }: { label: string; children: ReactNode }) {
  return <nav className="h5-page-menu" aria-label={label}>{children}</nav>;
}

export function H5MenuIcon({ code }: { code: string }) {
  const [Icon, tint] = Object.prototype.hasOwnProperty.call(menuIcons, code) ? menuIcons[code] : [SolutionOutlined];
  return <Icon aria-hidden className="h5-menu-icon" data-tint={tint} />;
}

type NavLinkProps = {
  to: string;
  code: string;
  children: ReactNode;
  icon?: ReactNode;
  arrow?: ReactNode;
  preload?: () => void;
};

export function canPreloadH5Menu() {
  const network = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return navigator.onLine && !network?.saveData && !network?.effectiveType?.includes("2g") && network?.effectiveType !== "3g";
}

export function H5NavLink({ to, code, icon, arrow, children, preload }: NavLinkProps) {
  const { pathname } = useLocation();
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // 仅预载设置首页和业务字典，其余入口在按下或聚焦时加载。
    const node = link.current;
    if (!node || !preload || (to !== "/settings" && to !== "/settings/business-dictionary") || typeof IntersectionObserver === "undefined") return;
    if (!canPreloadH5Menu()) return;
    const observer = new IntersectionObserver(entries => {
      if (!document.hidden && entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        preload();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [preload, to]);
  return <Link ref={link} className="h5-page-menu__link" to={to} onMouseEnter={preload} onPointerDown={preload} onFocus={preload} state={h5ParentState(pathname)}>
    {icon ?? <H5MenuIcon code={code} />}
    <span className="h5-menu-label">{children}</span>
    {arrow ?? <RightOutlined className="h5-menu-arrow" aria-hidden />}
  </Link>;
}
