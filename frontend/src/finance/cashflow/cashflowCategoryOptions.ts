import { ACTIVE_CASHFLOW_CATEGORY_OPTIONS } from "../../shared/lib/labels";
import type { studioCategories } from "../shared/studioCategories";

const directionByCategory: Record<string, string> = {
  BUY: "OUT", SELL: "IN", REBATE: "IN", INSTALLMENT_PAYMENT: "IN",
  DEPOSIT_HOLD: "OUT", DEPOSIT_RELEASE: "IN",
};

/** 退款、其他和划转可有两个方向。押金流水跟随原押金账簿。 */
export function cashflowCategoryOptions(
  studio: ReturnType<typeof studioCategories>,
  ledger = "", direction = "", excludeTransfers = false,
) {
  const labels = new Map<string, string>();
  if (ledger !== "BUSINESS") {
    for (const { value, label } of studio.options) {
      const name = direction ? studio.label(value, direction) : label;
      if (name) labels.set(value, name);
    }
  }
  const business = ACTIVE_CASHFLOW_CATEGORY_OPTIONS.filter(({ value }) => {
    if (ledger === "STUDIO" && !value.startsWith("DEPOSIT_")) return false;
    if (excludeTransfers && value === "TRANSFER") return false;
    return !direction || !directionByCategory[value] || directionByCategory[value] === direction;
  }).map(({ value, label }) => {
    const name = labels.get(value);
    labels.delete(value);
    return { value, label: name && name !== label ? label + " / " + name : label };
  });
  return [
    { label: ledger === "STUDIO" ? "押金类别" : "业务类别", options: business },
    { label: "工作室类别", options: Array.from(labels, ([value, label]) => ({ value, label })) },
  ].filter(group => group.options.length);
}
