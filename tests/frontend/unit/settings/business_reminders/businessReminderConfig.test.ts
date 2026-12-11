import { describe, expect, it } from "vitest";
import { buildBusinessReminderOptions, DEFAULT_BUSINESS_REMINDER_CONFIG, parseBusinessReminderConfig } from "@/settings/config_center/business_rules/reminders/businessReminderConfig";
import { inventoryAgeLevel, parseInventoryAgeLevels } from "@/shared/lib/inventoryAgeLevels";

describe("业务提醒配置", () => {
  it("按已配置的在手天数分级，并在边界正确切换颜色", () => {
    const levels = parseInventoryAgeLevels([{ value: "inventory_age_green_max", label: "7" }, { value: "inventory_age_yellow_max", label: "30" }]);
    expect([0, 7, 8, 30, 31].map((days) => inventoryAgeLevel(days, levels))).toEqual(["green", "green", "yellow", "yellow", "red"]);
    expect(inventoryAgeLevel(null, levels)).toBeNull();
    expect(parseInventoryAgeLevels([])).toEqual({ greenMax: 7, yellowMax: 30 });
    expect(parseInventoryAgeLevels([{ value: "inventory_age_green_max", label: "30" }, { value: "inventory_age_yellow_max", label: "7" }])).toEqual({ greenMax: 7, yellowMax: 30 });
    expect(inventoryAgeLevel(11, { greenMax: 10, yellowMax: 20 })).toBe("yellow");
  });
  it("未配置时使用默认规则", () => {
    expect(parseBusinessReminderConfig()).toEqual(DEFAULT_BUSINESS_REMINDER_CONFIG);
  });

  it("读取已保存的提醒天数和开关", () => {
    expect(parseBusinessReminderConfig([
      { value: "inventory_aging_days", label: "14" },
      { value: "profit_notifications_enabled", label: "0" },
      { value: "overdue_installments_enabled", label: "1" },
    ])).toEqual({
      profitStartDate: "",
      latest: { profit_pending: ["visible", "pinned"], profit_allocated: ["visible"], profit_modified: ["visible"], inventory: ["visible"], overdue: ["visible"] },
      inventoryAgingDays: 14,
      inventoryAgeGreenMax: 7,
      inventoryAgeYellowMax: 30,
      profitNotificationsEnabled: [],
      overdueInstallmentsEnabled: true,
    });
    expect(() => parseBusinessReminderConfig([{ value: "profit_notifications_enabled", label: "invalid" }])).toThrow("业务提醒开关配置无效");
  });

  it("保存和清空分润起算日期", () => {
    const config = { ...DEFAULT_BUSINESS_REMINDER_CONFIG, profitStartDate: "2026-10-16" };
    expect(parseBusinessReminderConfig(buildBusinessReminderOptions(config)).profitStartDate).toBe("2026-10-16");
    expect(buildBusinessReminderOptions({ ...config, profitStartDate: "" }).some(item => item.value === "profit_start_date")).toBe(false);
  });

  it("库存预警自定义上限可保存回读，且保留分润起算日期", () => {
    const config = { ...DEFAULT_BUSINESS_REMINDER_CONFIG, profitStartDate: "2026-11-16", inventoryAgeGreenMax: 10, inventoryAgeYellowMax: 20 };
    const options = buildBusinessReminderOptions(config);
    expect(parseBusinessReminderConfig(options)).toEqual(config);
    expect(options).toContainEqual({ value: "inventory_age_green_max", label: "10" });
    expect(options).toContainEqual({ value: "inventory_age_yellow_max", label: "20" });
  });

  it("只接受 1 至 365 的 ASCII 整数天数，非法值回退默认天数", () => {
    for (const label of ["1e2", "1.0", "3.5", "+1", " 1", "1 ", "1\n", "1\r", "1\r\n", "１", "0", "-1", "366", "9".repeat(400)]) {
      expect(parseBusinessReminderConfig([{ value: "inventory_aging_days", label }]).inventoryAgingDays, label).toBe(7);
    }
    expect(parseBusinessReminderConfig([{ value: "inventory_aging_days", label: "0008" }]).inventoryAgingDays).toBe(8);
    expect(parseBusinessReminderConfig([{ value: "inventory_aging_days", label: `${"0".repeat(5000)}1` }]).inventoryAgingDays).toBe(1);
    expect(parseBusinessReminderConfig([{ value: "inventory_aging_days", label: "1" }]).inventoryAgingDays).toBe(1);
    expect(parseBusinessReminderConfig([{ value: "inventory_aging_days", label: "365" }]).inventoryAgingDays).toBe(365);
  });

  it("分别保存三类最新消息的显示与置顶", () => {
    const options = buildBusinessReminderOptions({
      ...DEFAULT_BUSINESS_REMINDER_CONFIG, latest: { profit_pending: [], profit_allocated: [], profit_modified: [], inventory: ["visible", "pinned"], overdue: ["pinned"] },
    });
    expect(parseBusinessReminderConfig(options).latest).toEqual({ profit_pending: [], profit_allocated: [], profit_modified: [], inventory: ["visible", "pinned"], overdue: ["pinned"] });
  });

  it("三类分润可以独立保存，也可全部关闭", () => {
    for (const selected of [[], ["profit_modified_enabled"], ["profit_allocated_enabled", "profit_modified_enabled"]] as const) {
      const config = { ...DEFAULT_BUSINESS_REMINDER_CONFIG, inventoryAgingDays: 14, profitNotificationsEnabled: [...selected], overdueInstallmentsEnabled: false };
      const options = buildBusinessReminderOptions(config);
      expect(parseBusinessReminderConfig(options)).toEqual(config);
      expect(options.find((item) => item.value === "profit_pending_enabled")?.label).toBe("0");
    }
  });
});
