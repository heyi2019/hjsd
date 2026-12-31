import { readPolicies, type Policies } from "./notificationPolicies";
import type { OptionItem } from "../../../../shared/api/types/common";
import { DEFAULT_INVENTORY_AGE_LEVELS, INVENTORY_AGE_LEVEL_KEYS, parseInventoryAgeLevels } from "@/shared/lib/inventory/inventoryAgeLevels";

export const BUSINESS_REMINDER_CONFIG_CODE = "BUSINESS_OVERVIEW_REMINDERS";
const UNSET_INVENTORY_AGING_DAYS = "UNSET";

export const profitReminderOptions = [
  { value: "profit_pending_enabled", label: "待配置" },
  { value: "profit_allocated_enabled", label: "已配置" },
  { value: "profit_modified_enabled", label: "已修改" },
] as const;
type ProfitReminderKey = typeof profitReminderOptions[number]["value"];

export const latestOptions = [
  { value: "visible", label: "显示在最新消息" },
  { value: "pinned", label: "置顶" },
] as const;
export type ReminderGroup = "profit_pending" | "profit_allocated" | "profit_modified" | "inventory" | "overdue" | "due" | "deposit";
type LatestOption = typeof latestOptions[number]["value"];

export const inventoryOverrides = [
  { name: "inventoryHsDays", label: "回收" },
  { name: "inventoryThDays", label: "提号" },
  { name: "inventoryDgDays", label: "代挂" },
] as const;

export interface BusinessReminderConfig {
  notificationRules: Policies;
  profitStartDate: string;
  latest: Record<ReminderGroup, LatestOption[]>;
  inventoryAgingDays: number | null;
  inventoryCostLimit: string | null;
  inventoryHsDays: number | null;
  inventoryThDays: number | null;
  inventoryDgDays: number | null;
  inventoryRepeatDays: number | null;
  installmentDueDays: number | null;
  depositOverdueDays: number | null;
  depositHoldingDays: number | null;
  auditActionCode: boolean;
  auditEntityCode: boolean;
  auditAutoCount: boolean;
  inboxTitle: string;
  inboxEmpty: string;
  auditTitle: string;
  autoReadInventory: boolean;
  autoReadInstallment: boolean;
  autoReadDeposit: boolean;
  inventoryOwnerOnly: boolean;
  installmentOwnerOnly: boolean;
  depositCreatorOnly: boolean;
  inventoryAgeGreenMax: number;
  inventoryAgeYellowMax: number;
  profitNotificationsEnabled: ProfitReminderKey[];
  overdueInstallmentsEnabled: boolean;
}

export const DEFAULT_BUSINESS_REMINDER_CONFIG: BusinessReminderConfig = {
  notificationRules: {},
  profitStartDate: "",
  latest: { profit_pending: ["visible", "pinned"], profit_allocated: ["visible"], profit_modified: ["visible"], inventory: ["visible"], overdue: ["visible"], due: ["visible"], deposit: ["visible"] },
  inventoryAgingDays: 7,
  inventoryCostLimit: null,
  inventoryHsDays: null,
  inventoryThDays: null,
  inventoryDgDays: null,
  inventoryRepeatDays: null,
  installmentDueDays: null,
  depositOverdueDays: null,
  depositHoldingDays: null,
  auditActionCode: false,
  auditEntityCode: false,
  auditAutoCount: false,
  inboxTitle: "",
  inboxEmpty: "",
  auditTitle: "",
  autoReadInventory: false,
  autoReadInstallment: false,
  autoReadDeposit: false,
  inventoryOwnerOnly: false,
  installmentOwnerOnly: false,
  depositCreatorOnly: false,
  inventoryAgeGreenMax: DEFAULT_INVENTORY_AGE_LEVELS.greenMax,
  inventoryAgeYellowMax: DEFAULT_INVENTORY_AGE_LEVELS.yellowMax,
  profitNotificationsEnabled: profitReminderOptions.map((item) => item.value),
  overdueInstallmentsEnabled: true,
};

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value || /[^0-9]/.test(value)) return fallback;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= 365 ? parsed : fallback;
}

function enabled(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (value !== "0" && value !== "1") throw new Error("业务提醒开关配置无效");
  return value === "1";
}

export function parseBusinessReminderConfig(options?: OptionItem[] | null): BusinessReminderConfig {
  const values = new Map((options ?? []).map((item) => [item.value, item.label]));
  const ageLevels = parseInventoryAgeLevels(options);
  const legacyEnabled = enabled(values.get("profit_notifications_enabled"), true);
  const latest = (group: ReminderGroup) => latestOptions.map(({ value }) => value).filter((flag) =>
    enabled(values.get(`${group}_latest_${flag}`) ?? (group.startsWith("profit_") ? values.get(`profit_latest_${flag}`) : undefined), DEFAULT_BUSINESS_REMINDER_CONFIG.latest[group].includes(flag)));
  return {
    notificationRules: readPolicies(values),
    profitStartDate: values.get("profit_start_date") ?? "",
    latest: { profit_pending: latest("profit_pending"), profit_allocated: latest("profit_allocated"), profit_modified: latest("profit_modified"), inventory: latest("inventory"), overdue: latest("overdue"), due: latest("due"), deposit: latest("deposit") },
    inventoryAgingDays: values.get("inventory_aging_days") === UNSET_INVENTORY_AGING_DAYS ? null : positiveInteger(values.get("inventory_aging_days"), 7),
    inventoryCostLimit: values.get("inventory_cost_limit") ?? null,
    inventoryHsDays: positiveInteger(values.get("inventory_hs_days"), 0) || null,
    inventoryThDays: positiveInteger(values.get("inventory_th_days"), 0) || null,
    inventoryDgDays: positiveInteger(values.get("inventory_dg_days"), 0) || null,
    inventoryRepeatDays: positiveInteger(values.get("inventory_repeat_days"), 0) || null,
    installmentDueDays: values.get("installment_due_days") === "0" ? 0 : positiveInteger(values.get("installment_due_days"), 0) || null,
    depositOverdueDays: positiveInteger(values.get("deposit_overdue_days"), 0) || null,
    depositHoldingDays: positiveInteger(values.get("deposit_holding_days"), 0) || null,
    auditActionCode: enabled(values.get("audit_action_code"), false),
    auditEntityCode: enabled(values.get("audit_entity_code"), false),
    auditAutoCount: enabled(values.get("audit_auto_count"), false),
    inboxTitle: values.get("inbox_title") ?? "",
    inboxEmpty: values.get("inbox_empty") ?? "",
    auditTitle: values.get("audit_title") ?? "",
    autoReadInventory: enabled(values.get("auto_read_inventory"), false),
    autoReadInstallment: enabled(values.get("auto_read_installment"), false),
    autoReadDeposit: enabled(values.get("auto_read_deposit"), false),
    inventoryOwnerOnly: enabled(values.get("inventory_owner_only"), false),
    installmentOwnerOnly: enabled(values.get("installment_owner_only"), false),
    depositCreatorOnly: enabled(values.get("deposit_creator_only"), false),
    inventoryAgeGreenMax: ageLevels.greenMax,
    inventoryAgeYellowMax: ageLevels.yellowMax,
    profitNotificationsEnabled: profitReminderOptions.map((item) => item.value).filter((key) => enabled(values.get(key), legacyEnabled)),
    overdueInstallmentsEnabled: enabled(values.get("overdue_installments_enabled"), DEFAULT_BUSINESS_REMINDER_CONFIG.overdueInstallmentsEnabled),
  };
}

export function buildBusinessReminderOptions(config: BusinessReminderConfig): OptionItem[] {
  return [
    ...Object.entries(config.notificationRules ?? {}).filter(([, rule]) => Object.keys(rule).length)
      .map(([key, rule]) => ({ value: "notify_" + key, label: JSON.stringify(rule) })),
    ...(config.inventoryCostLimit ? [{ value: "inventory_cost_limit", label: config.inventoryCostLimit }] : []),
    ...(config.inventoryHsDays == null ? [] : [{ value: "inventory_hs_days", label: String(config.inventoryHsDays) }]),
    ...(config.inventoryThDays == null ? [] : [{ value: "inventory_th_days", label: String(config.inventoryThDays) }]),
    ...(config.inventoryDgDays == null ? [] : [{ value: "inventory_dg_days", label: String(config.inventoryDgDays) }]),
    ...(config.inventoryRepeatDays == null ? [] : [{ value: "inventory_repeat_days", label: String(config.inventoryRepeatDays) }]),
    ...(config.installmentDueDays == null ? [] : [{ value: "installment_due_days", label: String(config.installmentDueDays) }]),
    ...(config.depositOverdueDays == null ? [] : [{ value: "deposit_overdue_days", label: String(config.depositOverdueDays) }]),
    ...(config.depositHoldingDays == null ? [] : [{ value: "deposit_holding_days", label: String(config.depositHoldingDays) }]),
    ...(config.auditActionCode ? [{ value: "audit_action_code", label: "1" }] : []),
    ...(config.auditEntityCode ? [{ value: "audit_entity_code", label: "1" }] : []),
    ...(config.auditAutoCount ? [{ value: "audit_auto_count", label: "1" }] : []),
    ...((config.inboxTitle ?? "").trim() ? [{ value: "inbox_title", label: config.inboxTitle.trim() }] : []),
    ...((config.inboxEmpty ?? "").trim() ? [{ value: "inbox_empty", label: config.inboxEmpty.trim() }] : []),
    ...((config.auditTitle ?? "").trim() ? [{ value: "audit_title", label: config.auditTitle.trim() }] : []),
    ...(config.autoReadInventory ? [{ value: "auto_read_inventory", label: "1" }] : []),
    ...(config.autoReadInstallment ? [{ value: "auto_read_installment", label: "1" }] : []),
    ...(config.autoReadDeposit ? [{ value: "auto_read_deposit", label: "1" }] : []),
    { value: "inventory_owner_only", label: config.inventoryOwnerOnly ? "1" : "0" },
    { value: "installment_owner_only", label: config.installmentOwnerOnly ? "1" : "0" },
    { value: "deposit_creator_only", label: config.depositCreatorOnly ? "1" : "0" },
    ...(config.profitStartDate ? [{ value: "profit_start_date", label: config.profitStartDate }] : []),
    { value: "inventory_aging_days", label: config.inventoryAgingDays == null ? UNSET_INVENTORY_AGING_DAYS : String(config.inventoryAgingDays) },
    { value: INVENTORY_AGE_LEVEL_KEYS.green, label: String(config.inventoryAgeGreenMax) },
    { value: INVENTORY_AGE_LEVEL_KEYS.yellow, label: String(config.inventoryAgeYellowMax) },
    ...Object.entries(config.latest).flatMap(([group, flags]) => latestOptions.map(({ value }) => ({
      value: `${group}_latest_${value}`, label: flags.includes(value) ? "1" : "0",
    }))),
    ...profitReminderOptions.map(({ value }) => ({ value, label: config.profitNotificationsEnabled.includes(value) ? "1" : "0" })),
    { value: "overdue_installments_enabled", label: config.overdueInstallmentsEnabled ? "1" : "0" },
  ];
}
