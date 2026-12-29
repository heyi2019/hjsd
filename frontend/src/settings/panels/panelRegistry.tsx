import { PageLoading } from "@/shared/ui/PageLoading";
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
import { useSession } from "../../shared/state/session";
import { preloadablePage } from "../../shared/reload/moduleRecovery";

const BusinessDictionaryPanel = preloadablePage(() => import("../business_dictionary/BusinessDictionaryPanel").then(module => ({ default: module.BusinessDictionaryPanel })));
const GameKnowledgePanel = preloadablePage(() => import("../config_center/business_categories/games/GameKnowledgePanel").then(module => ({ default: module.GameKnowledgePanel })));
const GameTypeSettingsPanel = preloadablePage(() => import("../config_center/business_categories/games/GameTypeSettingsPanel").then(module => ({ default: module.GameTypeSettingsPanel })));
const IntermediaryPlatformSettingsPanel = preloadablePage(() => import("../config_center/business_categories/intermediary/IntermediaryPlatformSettingsPanel").then(module => ({ default: module.IntermediaryPlatformSettingsPanel })));
const OrderTypesPanel = preloadablePage(() => import("../config_center/business_categories/order_types/OrderTypesPanel").then(module => ({ default: module.OrderTypesPanel })));
const OrderFormFieldsPanel = preloadablePage(() => import("../config_center/field_configuration/form_fields/OrderFormFieldsPanel").then(module => ({ default: module.OrderFormFieldsPanel })));
const ListColumnsPanel = preloadablePage(() => import("../config_center/field_configuration/list_columns/ListColumnsPanel").then(module => ({ default: module.ListColumnsPanel })));
const CounterpartyProfileSettingsPanel = preloadablePage(() => import("../config_center/business_categories/counterparties/CounterpartyProfileSettingsPanel").then(module => ({ default: module.CounterpartyProfileSettingsPanel })));
const CustomerProfileSettingsPanel = preloadablePage(() => import("../config_center/business_categories/customers/CustomerProfileSettingsPanel").then(module => ({ default: module.CustomerProfileSettingsPanel })));
const PoolsPanel = preloadablePage(() => import("../config_center/business_categories/fund_accounts/PoolsPanel").then(module => ({ default: module.PoolsPanel })));
const SequencesPanel = preloadablePage(() => import("../config_center/numbering/SequencesPanel").then(module => ({ default: module.SequencesPanel })));
const OrganizationSettingsPanel = preloadablePage(() => import("../users/OrganizationSettingsPanel").then(module => ({ default: module.OrganizationSettingsPanel })));
const RolesPanel = preloadablePage(() => import("../users/roles/RolesPanel").then(module => ({ default: module.RolesPanel })));
const AppearancePanel = preloadablePage(() => import("../appearance/AppearancePanel").then(module => ({ default: module.AppearancePanel })));
const WorkbenchPreferences = preloadablePage(() => import("../config_center/preferences/WorkbenchPreferences").then(module => ({ default: module.WorkbenchPreferences })));
const WorkbenchSchedulePanel = preloadablePage(() => import("../config_center/preferences/WorkbenchSchedulePanel").then(module => ({ default: module.WorkbenchSchedulePanel })));
const ExportPreferences = preloadablePage(() => import("../config_center/preferences/ExportPreferences").then(module => ({ default: module.ExportPreferences })));
const BusinessReminderSettingsPanel = preloadablePage(() => import("../config_center/business_rules/reminders/BusinessReminderSettingsPanel").then(module => ({ default: module.BusinessReminderSettingsPanel })));
const BusinessPeriodSettingsPanel = preloadablePage(() => import("../config_center/business_rules/business_period/BusinessPeriodSettingsPanel").then(module => ({ default: module.BusinessPeriodSettingsPanel })));
const CompanyProfitSettingsPanel = preloadablePage(() => import("../config_center/business_rules/profit_rules/CompanyProfitSettingsPanel").then(module => ({ default: module.CompanyProfitSettingsPanel })));
const AuditPanel = preloadablePage(() => import("../audit/AuditPanel").then(module => ({ default: module.AuditPanel })));
const AiSettingsPanel = preloadablePage(() => import("../ai_configuration/AiSettingsPanel").then(module => ({ default: module.AiSettingsPanel })));
const VersionHistoryPanel = preloadablePage(() => import("../version_history/VersionHistoryPanel").then(module => ({ default: module.VersionHistoryPanel })));

const OptionDictionarySection = preloadablePage(() =>
  import("@/settings/shared/OptionDictionarySection").then(module => ({ default: module.OptionDictionarySection })),
);

const OrderImportPanel = preloadablePage(() => import("../imports/OrderImportPanel").then(m => ({ default: m.OrderImportPanel })));

const StudioImportPanel = preloadablePage(() => import("../imports/StudioImportPanel").then(m => ({ default: m.StudioImportPanel })));

const PayrollImportPanel = preloadablePage(() => import("../imports/PayrollImportPanel").then(m => ({ default: m.PayrollImportPanel })));

function ImportWorkspace({ templateOnly }: { templateOnly: boolean }) {
  const { can, dataOwnerKey } = useSession();
  return <Suspense fallback={<PageLoading />}>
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
  "business-dictionary": (_, active) => <BusinessDictionaryPanel active={active} />,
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

const panelPreloads = new Map<string, () => Promise<void>>([
  ["game-knowledge", GameKnowledgePanel.preload],
  ["ai-configuration", AiSettingsPanel.preload],
  ["business-dictionary", BusinessDictionaryPanel.preload],
  ["business-reminders", BusinessReminderSettingsPanel.preload],
  ["inventory-alerts", BusinessReminderSettingsPanel.preload],
  ["interface-copy", BusinessReminderSettingsPanel.preload],
  ["automation", BusinessReminderSettingsPanel.preload],
  ["audit-display", BusinessReminderSettingsPanel.preload],
  ["workbench-layout", WorkbenchPreferences.preload],
  ["workbench-schedule", WorkbenchSchedulePanel.preload],
  ["export-template", ExportPreferences.preload],
  ["business-period", BusinessPeriodSettingsPanel.preload],
  ["company-profit", CompanyProfitSettingsPanel.preload],
  ["order-types", OrderTypesPanel.preload],
  ["form-fields", OrderFormFieldsPanel.preload],
  ["list-columns", ListColumnsPanel.preload],
  ["sequences", SequencesPanel.preload],
  ["pools", PoolsPanel.preload],
  ["game-types", GameTypeSettingsPanel.preload],
  ["intermediary-platforms", IntermediaryPlatformSettingsPanel.preload],
  ["customer-profile", CustomerProfileSettingsPanel.preload],
  ["counterparty-profile", CounterpartyProfileSettingsPanel.preload],
  ["studio-expense-items", OptionDictionarySection.preload],
  ["organization", OrganizationSettingsPanel.preload],
  ["roles", RolesPanel.preload],
  ["audit", AuditPanel.preload],
  ["appearance", AppearancePanel.preload],
  ["version-history", VersionHistoryPanel.preload],
  ["order-import", OrderImportPanel.preload],
  ["import-template", OrderImportPanel.preload],
]);

export function settingsPanelPreload(key: string) {
  return panelPreloads.get(key);
}
