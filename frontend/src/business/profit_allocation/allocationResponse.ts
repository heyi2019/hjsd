import type { ProfitAllocationList } from "../../shared/api/types/profitAllocation";
import { isMoneyString } from "../../shared/lib/money";
import { convertAllocationValue } from "./allocationHelpers";

/** 返回公司比例是否未配置；响应不符合分润表单契约时返回 null。 */
export function unconfiguredCompanyRate(result: ProfitAllocationList): boolean | null {
  if (!result || !Array.isArray(result.items)) return null;
  if ([result.allocation_allowed, result.rule_configured, result.company_rate_editable, result.needs_adjustment]
    .some((value) => typeof value !== "boolean")) return null;

  const unconfigured = (result.company_rate_editable || !result.rule_configured)
    && result.company_rate === null && result.allocatable_profit === null;
  const types = ["BUY", "SELL", "OPERATION", "COMPANY"] as const;
  const validIds = (value: unknown) => Array.isArray(value) && value.every((id) => Number.isSafeInteger(id) && id > 0);
  const validFormAmount = (value: unknown) => value === "" || isMoneyString(value);
  const validRows = Array.isArray(result.form_rows) && result.form_rows.length === types.length
    && types.every((kind) => result.form_rows.filter((row) => row?.allocation_type === kind).length === 1)
    && result.form_rows.every((row) => validIds(row.employee_ids) && typeof row.role === "string"
      && validFormAmount(row.allocation_rate) && validFormAmount(row.allocation_amount));
  if (typeof result.order_profit !== "string" || convertAllocationValue(result.order_profit, "RATE_TO_AMOUNT", "0") === null
    || (!unconfigured && (!isMoneyString(result.company_rate)
      || convertAllocationValue("100", "RATE_TO_AMOUNT", result.company_rate) === null
      || !isMoneyString(result.allocatable_profit)))
    || !result.totals_by_type || !result.action_candidates || !validRows
    || !types.every((key) => validIds(result.action_candidates[key]))) return null;
  return unconfigured;
}
