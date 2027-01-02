import dayjs from "dayjs";
import { isDecimalString, isMoneyString } from "../../shared/lib/money";
import type { InvestmentReportData, CommissionReport, DailyPnlRow, DataCenterSummary, MonthlyPnlReport, OrderProfitReport, PayrollExpensesReportData } from "../../shared/api/types/reporting";

const isRecord = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const hasRows = (value: unknown): value is object[] => Array.isArray(value) && value.every(isRecord);

export function validOverview(data: DataCenterSummary) {
  return isCount(data.order_count) && isCount(data.active_order_count) && data.active_order_count <= data.order_count
    && [data.operating_profit, data.recognized_income, data.recognized_expense,
      data.in_transit_cost, data.deposit_held, data.sold_cost].every(value => value == null || isDecimalString(value));
}

function validDay(day: unknown): day is string {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && dayjs(day).format("YYYY-MM-DD") === day;
}

export function validDaily(data: { items: DailyPnlRow[] }) {
  return hasRows(data.items) && data.items.every(row => validDay(row.date)
    && [row.inbound_occupied, row.outbound_profit, row.order_net_profit, row.studio_net,
      row.operating_profit, row.recognized_income, row.recognized_expense, row.net_profit].every(isMoneyString));
}

export function validTotals(data: { items: unknown[]; total: object; count?: number }) {
  return hasRows(data.items) && isRecord(data.total) && (data.count === undefined || isCount(data.count));
}

function validProfitAmounts(row: OrderProfitReport["total"]) {
  return [row.income, row.cost, row.rebate, row.net_profit].every(isMoneyString);
}

export function validOrderProfit(data: OrderProfitReport) {
  return validTotals(data) && validProfitAmounts(data.total) && data.items.every(row =>
    validProfitAmounts(row) && isMoneyString(row.personnel_cost) && isMoneyString(row.order_net_profit));
}

function validMonth(month: string) {
  return typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export function validInvestment(data: InvestmentReportData) {
  const amounts = (row: InvestmentReportData["total"] | InvestmentReportData["items"][number]) =>
    [row.investment, row.operating_profit, row.withdrawal].every(isDecimalString);
  return validTotals(data) && amounts(data.total) && isDecimalString(data.total.net_profit)
    && data.items.every(row => validMonth(row.month) && amounts(row));
}

export function validMonthly(data: MonthlyPnlReport) {
  const amounts = (row: MonthlyPnlReport["total"]) =>
    [row.recognized_income, row.recognized_expense, row.net_profit, row.order_profit, row.sales_income,
      row.studio_other_income, row.studio_expense, row.order_net_profit, row.studio_net, row.cost,
      row.operating_expense, row.rebate_income, row.operating_profit].every(isMoneyString);
  return validTotals(data) && amounts(data.total) && data.items.every(row => validMonth(row.month) && amounts(row));
}

export function validPayrollExpenses(data: PayrollExpensesReportData) {
  const amounts = (row: PayrollExpensesReportData["total"]) =>
    [row.gross, row.deduction, row.net].every(isDecimalString);
  const person = (row: PayrollExpensesReportData["people"][number]) =>
    (row.employee_id === null || isCount(row.employee_id)) && typeof row.employee_name === "string" && amounts(row);
  return validTotals(data) && amounts(data.total) && hasRows(data.people) && data.people.every(person)
    // 未关联工资单的历史记录用负流水 ID 与发放 ID 区分。
    && data.items.every(row => person(row) && Number.isSafeInteger(row.id)
      && validDay(row.paid_on) && validDay(row.recognized_on)
      && ((row.period_start === null && row.period_end === null)
        || (validDay(row.period_start) && validDay(row.period_end) && row.period_start <= row.period_end)));
}

export function validCommission(data: CommissionReport) {
  return isRecord(data.total) && isCount(data.total.order_count)
    && hasRows(data.order_groups) && data.order_groups.every(group => hasRows(group.orders))
    && (data.people === undefined || hasRows(data.people))
    && (data.people_summary === undefined || hasRows(data.people_summary));
}
