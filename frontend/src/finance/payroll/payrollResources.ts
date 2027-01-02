import type { PayrollMonth, PayrollProject, PayrollRow } from "../../shared/api/payroll.api";
import { isMoneyString } from "../../shared/lib/money";

const validId = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const validIssue = (item: PayrollMonth["unidentified_pending_orders"][number]) => Boolean(item && validId(item.order_id)
  && typeof item.reason === "string" && (item.order_no === undefined || typeof item.order_no === "string"));
const nonNegativeMoney = (value: unknown) => isMoneyString(value) && !value.startsWith("-");

export function validPayrollRow(row: PayrollRow): boolean {
  return Boolean(row && validId(row.user_id)
    && typeof row.user_name === "string"
    && [row.profit, row.bonus, row.deduction, row.carry, row.gross, row.result, row.next_carry].every(isMoneyString)
    && [row.payable, row.remaining].every(nonNegativeMoney) && isMoneyString(row.paid)
    && (row.overpaid === undefined || nonNegativeMoney(row.overpaid))
    && ["DRAFT", "UNPAID", "PARTIAL", "PAID", "SETTLED", "OVERPAID"].includes(row.status)
    && (row.locked_at === null || typeof row.locked_at === "string")
    && (!row.detail_required || (Number.isSafeInteger(row.pending_order_count) && (row.pending_order_count ?? -1) >= 0))
    && Array.isArray(row.pending_orders) && row.pending_orders.every(validIssue)
    && Array.isArray(row.items) && row.items.every((item) => item && validId(item.id) && typeof item.name === "string"
      && (item.kind === "BONUS" || item.kind === "DEDUCTION") && nonNegativeMoney(item.amount)
      && (item.note == null || typeof item.note === "string"))
    && Array.isArray(row.orders) && row.orders.every((item) => item && validId(item.order_id)
      && typeof item.order_no === "string" && isMoneyString(item.amount) && typeof item.rule === "string")
    && Array.isArray(row.payments) && row.payments.every((item) => item && validId(item.id) && validId(item.pool_id)
      && typeof item.flow_no === "string" && typeof item.occurred_on === "string" && nonNegativeMoney(item.amount)
      && typeof item.operator === "string" && (item.note == null || typeof item.note === "string")));
}

/** 校验后再整体交给页面，避免部分响应进入工资计算和操作界面。 */
export function validatePayrollResources(salary: PayrollMonth, projects: PayrollProject[]): void {
  const summary = salary?.summary;
  if (!summary || ![summary.payable, summary.remaining].every(nonNegativeMoney) || !isMoneyString(summary.paid)
    || typeof summary.is_historical !== "boolean" || typeof summary.payment_due !== "boolean"
    || !(summary.payday === null || (Number.isInteger(summary.payday) && summary.payday >= 1 && summary.payday <= 31))
    || !Array.isArray(salary.items) || !Array.isArray(salary.unidentified_pending_orders)
    || !salary.unidentified_pending_orders.every(validIssue)
    || !salary.items.every(validPayrollRow)
    || !Array.isArray(projects) || !projects.every((project) => project && Number.isSafeInteger(project.id)
      && typeof project.name === "string" && (project.kind === "BONUS" || project.kind === "DEDUCTION") && typeof project.active === "boolean")) {
    throw new Error("工资数据不完整，请重新加载");
  }
}
