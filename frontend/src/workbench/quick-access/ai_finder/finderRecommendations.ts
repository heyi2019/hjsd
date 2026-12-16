import type { AiFinderItem } from "@/shared/api/aiFinder.api";
import { compareMoney } from "@/shared/lib/money";

function preferenceMisses(item: AiFinderItem) {
  if (item.match_score == null || item.unverified_conditions?.length) return Infinity;
  return item.missed_conditions.every(label => item.preferences?.includes(label))
    ? item.missed_conditions.length : Infinity;
}

/** 只在本次结果中推荐。手动展开取得新证据后重算，保留其他候选的相对位置。 */
export function finderRecommendations(items: AiFinderItem[]) {
  const rows = items.map(item => ({ item, misses: preferenceMisses(item), count: 0, lowest: "" }));
  const minimum = Math.min(...rows.map(row => row.misses));
  const relax = Number.isFinite(minimum) && minimum > 0;
  if (items.some(item => item.preferences?.length) && Number.isFinite(minimum)) {
    rows.sort((a, b) => Number(b.misses === minimum) - Number(a.misses === minimum));
  }

  const groups = new Map<string, number[]>();
  rows.forEach(({ item, misses }, index) => {
    const basis = item.price_basis;
    if (!basis || misses !== 0 || compareMoney(item.price, "0") !== 1) return;
    const key = JSON.stringify([basis.area, basis.server, basis.identity, [...item.matched_conditions].sort()]);
    const slots = groups.get(key) ?? [];
    slots.push(index);
    groups.set(key, slots);
  });
  for (const slots of groups.values()) {
    if (slots.length < 2) continue;
    const ranked = slots.map(index => rows[index]).sort((a, b) => compareMoney(a.item.price, b.item.price) ?? 0);
    slots.forEach((slot, i) => {
      rows[slot] = { ...ranked[i], count: slots.length, lowest: ranked[0].item.price };
    });
  }
  return rows.map(row => ({
    ...row, relaxed: relax && row.misses === minimum,
    bestPrice: !!row.lowest && compareMoney(row.item.price, row.lowest) === 0,
  }));
}
