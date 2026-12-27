/** 共享 UI 组件库：页面只组合这些原子，不各写一套卡片/表格/状态标签。 */

export { PageHeader } from "./PageHeader";
export { Select } from "./Select";
export { DataTable } from "./lists/DataTable";
export { StatCard, StatRow } from "./statistics/StatCard";
export { HelpHint } from "./HelpHint";
export { EntryCard, EntryRow } from "./EntryCard";
export { MoneyText } from "./MoneyText";
export { StatusTag } from "./StatusTag";
export { PermissionButton, PermissionGate } from "./PermissionButton";
export { ExportButton } from "./ExportButton";
export { ConfirmButton } from "./ConfirmButton";
export { InlineError } from "./InlineError";
export { ErrorBanner } from "./ErrorBanner";
export { AdaptiveFormGrid } from "./AdaptiveFormGrid/AdaptiveFormGrid";
export { FormField } from "./AdaptiveFormGrid/FormField";
export { MoneyInput } from "./AdaptiveFormGrid/MoneyInput";
export { CompactActions } from "./CompactActions";
export { DateField, dateValueFromEvent, dateValueProps } from "./DateField";

// 弹窗族独立母文件：业务弹窗（外壳 / 建单式注册表 / 三级容器 / 确认框）
// 统一从 ./modals 引用，不再在此逐个罗列。
export * from "./modals";
