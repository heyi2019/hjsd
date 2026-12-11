import type { OptionItem } from "../../../../shared/api/types/common";
import { DEFAULT_INVENTORY_AGE_LEVELS, INVENTORY_AGE_LEVEL_KEYS, parseInventoryAgeLevels } from "../../../../shared/lib/inventoryAgeLevels";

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
export type ReminderGroup = "profit_pending" | "profit_allocated" | "profit_modified" | "inventory" | "overdue";
type LatestOption = typeof latestOptions[number]["value"];

export interface BusinessReminderConfig {
  profitStartDate: string;
  latest: Record<ReminderGroup, LatestOption[]>;
  inventoryAgingDays: number | null;
  inventoryAgeGreenMax: number;
  inventoryAgeYellowMax: number;
  profitNotificationsEnabled: ProfitReminderKey[];
  overdueInstallmentsEnabled: boolean;
}

export const DEFAULT_BUSINESS_REMINDER_CONFIG: BusinessReminderConfig = {
  profitStartDate: "",
  latest: { profit_pending: ["visible", "pinned"], profit_allocated: ["visible"], profit_modified: ["visible"], inventory: ["visible"], overdue: ["visible"] },
  inventoryAgingDays: 7,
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
    profitStartDate: values.get("profit_start_date") ?? "",
    latest: { profit_pending: latest("profit_pending"), profit_allocated: latest("profit_allocated"), profit_modified: latest("profit_modified"), inventory: latest("inventory"), overdue: latest("overdue") },
    inventoryAgingDays: values.get("inventory_aging_days") === UNSET_INVENTORY_AGING_DAYS ? null : positiveInteger(values.get("inventory_aging_days"), 7),
    inventoryAgeGreenMax: ageLevels.greenMax,
    inventoryAgeYellowMax: ageLevels.yellowMax,
    profitNotificationsEnabled: profitReminderOptions.map((item) => item.value).filter((key) => enabled(values.get(key), legacyEnabled)),
    overdueInstallmentsEnabled: enabled(values.get("overdue_installments_enabled"), DEFAULT_BUSINESS_REMINDER_CONFIG.overdueInstallmentsEnabled),
  };
}

export function buildBusinessReminderOptions(config: BusinessReminderConfig): OptionItem[] {
  return [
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
