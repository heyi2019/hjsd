import {
  ApartmentOutlined, AppstoreOutlined, AuditOutlined, BellOutlined, BookOutlined, CalculatorOutlined,
  CalendarOutlined, ControlOutlined, EditOutlined, ExportOutlined, FileTextOutlined, FormOutlined,
  HistoryOutlined, HomeOutlined, IdcardOutlined, ImportOutlined, InteractionOutlined, OrderedListOutlined,
  PictureOutlined, RobotOutlined, SafetyCertificateOutlined, SettingOutlined, ShopOutlined, SkinOutlined,
  SolutionOutlined, TableOutlined, TeamOutlined, UserOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";
import type { ReactNode } from "react";
import { H5NavLink } from "@h5/shared/ui/H5Navigation";

// 图标只跟随配置键。菜单的文案、顺序和权限仍取自设置注册表。
const menuIcons: Record<string, typeof SettingOutlined> = {
  "business-dictionary": BookOutlined,
  "config-center": ControlOutlined,
  "game-knowledge": PictureOutlined,
  "ai-configuration": RobotOutlined,
  "order-import": ImportOutlined,
  organization: ApartmentOutlined,
  users: UserOutlined,
  teams: TeamOutlined,
  roles: SafetyCertificateOutlined,
  audit: AuditOutlined,
  appearance: SkinOutlined,
  "version-history": HistoryOutlined,
  FIELD: FormOutlined,
  MASTER: AppstoreOutlined,
  BUSINESS: SafetyCertificateOutlined,
  SEQUENCE: OrderedListOutlined,
  PREFERENCES: SettingOutlined,
  "form-fields": FormOutlined,
  "list-columns": TableOutlined,
  "order-types": AppstoreOutlined,
  pools: WalletOutlined,
  "game-types": PictureOutlined,
  "intermediary-platforms": ShopOutlined,
  "customer-profile": IdcardOutlined,
  "counterparty-profile": TeamOutlined,
  "studio-expense-items": CalculatorOutlined,
  "business-period": CalendarOutlined,
  "company-profit": CalculatorOutlined,
  sequences: OrderedListOutlined,
  "business-reminders": BellOutlined,
  "inventory-alerts": WarningOutlined,
  "workbench-layout": HomeOutlined,
  "workbench-schedule": PictureOutlined,
  "import-template": ImportOutlined,
  "export-template": ExportOutlined,
  automation: InteractionOutlined,
  "interface-copy": EditOutlined,
  "audit-display": FileTextOutlined,
};

export function H5SettingsLink({ to, code, children }: { to: string; code: string; children: ReactNode }) {
  const Icon = menuIcons[code] ?? SolutionOutlined;
  return <H5NavLink to={to}>
    <span className="h5-menu-label" data-section={code}><Icon aria-hidden /><span>{children}</span></span>
  </H5NavLink>;
}
