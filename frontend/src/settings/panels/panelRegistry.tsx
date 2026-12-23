import { preloadLabel } from "@/shared/ui/preloadLabel";
/** 配置项 key → 面板挂载函数 的单一注册表（第一性原理：消除 ConfigCenterPanel 内 switch 的重复映射）。
 *
 * 为什么不放进 configCatalog.ts：
 * configCatalog 是纯数据注册表，审计记录页直接复用它做配置项翻译；
 * 若在此引入面板组件会形成循环依赖。故面板挂载逻辑独立成此模块，
 * 由 ConfigCenterPanel 引用，面板本身不反向依赖本模块，无环。
 *
 * navigate 参数为配置中心内部跨面板跳转（如表单字段里的「配置游戏类型」）提供钩子，
 * 由调用方（ConfigCenterPanel）注入 setSelected。

 * 注：账期锁定（period-locks）已由 dev 彻底移除，本注册表不含该项。 */
import { Suspense, type ReactElement } from "react";
import { Tabs } from "antd";
import { BusinessDictionaryPanel } from "../business_dictionary/BusinessDictionaryPanel";
import { GameKnowledgePanel } from "../config_center/business_categories/games/GameKnowledgePanel";
import { GameTypeSettingsPanel } from "../config_center/business_categories/games/GameTypeSettingsPanel";
import { IntermediaryPlatformSettingsPanel } from "../config_center/business_categories/intermediary/IntermediaryPlatformSettingsPanel";
import { OrderTypesPanel } from "../config_center/business_categories/order_types/OrderTypesPanel";
import { OrderFormFieldsPanel } from "../config_center/field_configuration/form_fields/OrderFormFieldsPanel";
import { ListColumnsPanel } from "../config_center/field_configuration/list_columns/ListColumnsPanel";
import { CounterpartyProfileSettingsPanel } from "../config_center/business_categories/counterparties/CounterpartyProfileSettingsPanel";
import { OptionDictionarySection } from "../config_center/shared/OptionDictionarySection";
import { CustomerProfileSettingsPanel } from "../config_center/business_categories/customers/CustomerProfileSettingsPanel";
import { PoolsPanel } from "../config_center/business_categories/fund_accounts/PoolsPanel";
import { SequencesPanel } from "../config_center/numbering/SequencesPanel";
import { OrganizationSettingsPanel } from "../users/OrganizationSettingsPanel";
import { RolesPanel } from "../users/RolesPanel";
import { AppearancePanel } from "../../app/AppearancePanel";
import { WorkbenchPreferences } from "../config_center/preferences/WorkbenchPreferences";
import { WorkbenchSchedulePanel } from "../config_center/preferences/WorkbenchSchedulePanel";
import { ExportPreferences } from "../config_center/preferences/ExportPreferences";
import { BusinessReminderSettingsPanel } from "../config_center/business_rules/reminders/BusinessReminderSettingsPanel";
import { BusinessPeriodSettingsPanel } from "../config_center/business_rules/business_period/BusinessPeriodSettingsPanel";
import { CompanyProfitSettingsPanel } from "../config_center/business_rules/profit_rules/CompanyProfitSettingsPanel";
import { AuditPanel } from "../audit/AuditPanel";
import { useSession } from "../../shared/state/session";
import { preloadablePage } from "../../shared/reload/moduleRecovery";
import { AiSettingsPanel } from "../ai_configuration/AiSettingsPanel";
import { VersionHistoryPanel } from "../version_history/VersionHistoryPanel";

const OrderImportPanel = preloadablePage(() => import("../imports/OrderImportPanel").then(m => ({ default: m.OrderImportPanel })));

const StudioImportPanel = preloadablePage(() => import("../imports/StudioImportPanel").then(m => ({ default: m.StudioImportPanel })));

const PayrollImportPanel = preloadablePage(() => import("../imports/PayrollImportPanel").then(m => ({ default: m.PayrollImportPanel })));

export const preloadOrderImport = OrderImportPanel.preload;

function ImportWorkspace({ templateOnly }: { templateOnly: boolean }) {
  const { can, dataOwnerKey } = useSession();
  return <Suspense fallback={<div role="status">正在打开…</div>}>
    {templateOnly ? <OrderImportPanel templateOnly /> : <Tabs key={dataOwnerKey} items={[
      { key: "orders", label: preloadLabel("订单导入", OrderImportPanel.preload), children: <OrderImportPanel /> },
      ...(can("studio.create") ? [{ key: "studio", label: preloadLabel("工作室运营导入", StudioImportPanel.preload), children: <StudioImportPanel /> }] : []),
      ...(can("payroll.read") && can("payroll.read.all") && can("payroll.manage") ? [{ key: "payroll", label: preloadLabel("历史工资导入", PayrollImportPanel.preload), children: <PayrollImportPanel /> }] : []),
    ]} />}
  </Suspense>;
}

function orderImport(templateOnly = false) {
  return <ImportWorkspace templateOnly={templateOnly} />;
}

export type PanelRenderer = (navigate: (key: string) => void, active?: boolean) => ReactElement;

export const PANEL_REGISTRY: Record<string, PanelRenderer> = {
  "game-knowledge": () => <GameKnowledgePanel />,
  "ai-configuration": () => <AiSettingsPanel />,
  "business-dictionary": () => <BusinessDictionaryPanel />,
  "order-import": () => orderImport(),
  "business-reminders": (navigate) => <BusinessReminderSettingsPanel section="business-reminders" navigate={navigate} />,
  "inventory-alerts": (navigate) => <BusinessReminderSettingsPanel section="inventory-alerts" navigate={navigate} />,
  "interface-copy": (navigate) => <BusinessReminderSettingsPanel section="interface-copy" navigate={navigate} />,
  "automation": (navigate) => <BusinessReminderSettingsPanel section="automation" navigate={navigate} />,
  "audit-display": (navigate) => <BusinessReminderSettingsPanel section="audit-display" navigate={navigate} />,
  "workbench-layout": () => <WorkbenchPreferences />,
  "workbench-schedule": () => <WorkbenchSchedulePanel />,
  "import-template": () => orderImport(true),
  "export-template": () => <ExportPreferences />,
  "business-period": () => <BusinessPeriodSettingsPanel />,
  "company-profit": () => <CompanyProfitSettingsPanel />,
  "order-types": () => <OrderTypesPanel />,
  "form-fields": (nav) => (
    <OrderFormFieldsPanel
      onConfigureGameTypes={() => nav("game-types")}
      onConfigureIntermediaryPlatforms={() => nav("intermediary-platforms")}
      onConfigurePools={() => nav("pools")}
      onConfigureCustomerSource={() => nav("customer-profile")}
    />
  ),
  "list-columns": () => <ListColumnsPanel />,
  "sequences": () => <SequencesPanel />,
  "pools": () => <PoolsPanel />,
  "game-types": () => <GameTypeSettingsPanel />,
  "intermediary-platforms": () => <IntermediaryPlatformSettingsPanel />,
  "customer-profile": () => <CustomerProfileSettingsPanel />,
  "counterparty-profile": () => <CounterpartyProfileSettingsPanel />,
  "studio-expense-items": () => <Tabs className="dictionary-tabs" destroyOnHidden items={[
    { key: "expense", label: "支出", children: <OptionDictionarySection code="STUDIO_EXPENSE_ITEM" title="支出科目" allowDisable allowDefault /> },
    { key: "income", label: "收入", children: <OptionDictionarySection code="STUDIO_INCOME_ITEM" title="收入科目" allowDisable allowDefault /> },
  ]} />,
  "organization": () => <OrganizationSettingsPanel />,
  "roles": () => <RolesPanel />,
  "audit": () => <AuditPanel />,
  "appearance": () => <AppearancePanel />,
  "version-history": (_, active) => <VersionHistoryPanel visible={active} />,
};
