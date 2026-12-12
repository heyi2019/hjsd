import { isDecimalString } from "../../shared/lib/money";
import type { CommissionReport, DailyPnlRow, DataCenterSummary, MonthlyPnlReport, OrderProfitReport } from "../../shared/api/types/reporting";

const isRecord = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const hasRows = (value: unknown): value is object[] => Array.isArray(value) && value.every(isRecord);

export function validOverview(data: DataCenterSummary) {
  return isCount(data.order_count) && isCount(data.active_order_count) && data.active_order_count <= data.order_count;
}

export function validDaily(data: { items: DailyPnlRow[] }) {
  return hasRows(data.items) && data.items.every(row => typeof row.date === "string");
}

export function validTotals(data: { items: unknown[]; total: object; count?: number }) {
  return hasRows(data.items) && isRecord(data.total) && (data.count === undefined || isCount(data.count));
}

function validProfitAmounts(row: OrderProfitReport["total"]) {
  return [row.income, row.cost, row.rebate, row.net_profit].every(isDecimalString);
}

export function validOrderProfit(data: OrderProfitReport) {
  return validTotals(data) && validProfitAmounts(data.total) && data.items.every(validProfitAmounts);
}

export function validMonthly(data: MonthlyPnlReport) {
  return validTotals(data) && data.items.every(row => typeof row.month === "string");
}

export function validCommission(data: CommissionReport) {
  return isRecord(data.total) && isCount(data.total.order_count)
    && hasRows(data.order_groups) && data.order_groups.every(group => hasRows(group.orders))
    && (data.people === undefined || hasRows(data.people))
    && (data.people_summary === undefined || hasRows(data.people_summary));
}
