import type { OptionItem } from "@/shared/api/types/common";

export const INVENTORY_AGE_LEVEL_KEYS = { green: "inventory_age_green_max", yellow: "inventory_age_yellow_max" } as const;
export const DEFAULT_INVENTORY_AGE_LEVELS = { greenMax: 7, yellowMax: 30 };
export type InventoryAgeLevels = { greenMax: number; yellowMax: number };

export function parseInventoryAgeLevels(options?: OptionItem[] | null): InventoryAgeLevels {
  const values = new Map((options ?? []).map((item) => [item.value, item.label]));
  const green = values.get(INVENTORY_AGE_LEVEL_KEYS.green);
  const yellow = values.get(INVENTORY_AGE_LEVEL_KEYS.yellow);
  if (!green || !yellow || !/^\d{1,5}$/.test(green) || !/^\d{1,5}$/.test(yellow)) return DEFAULT_INVENTORY_AGE_LEVELS;
  const greenMax = Number(green);
  const yellowMax = Number(yellow);
  return greenMax >= 0 && greenMax < yellowMax && yellowMax <= 36500
    ? { greenMax, yellowMax } : DEFAULT_INVENTORY_AGE_LEVELS;
}

export function inventoryAgeLevel(days: number | null | undefined, levels: InventoryAgeLevels): "green" | "yellow" | "red" | null {
  if (days == null || !Number.isFinite(days) || days < 0) return null;
  return days <= levels.greenMax ? "green" : days <= levels.yellowMax ? "yellow" : "red";
}
