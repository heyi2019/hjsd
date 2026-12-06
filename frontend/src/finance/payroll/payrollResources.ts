import type { payrollApi } from "../../shared/api/payroll.api";
import { isMoneyString } from "../../shared/lib/money";

type Salary = Awaited<ReturnType<typeof payrollApi.month>>;
type Projects = Awaited<ReturnType<typeof payrollApi.projects>>;
type Settings = Awaited<ReturnType<typeof payrollApi.settings>>;

const validId = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
const validIssue = (item: Salary["unidentified_pending_orders"][number]) => Boolean(item && validId(item.order_id)
  && typeof item.reason === "string" && (item.order_no === undefined || typeof item.order_no === "string"));
const nonNegativeMoney = (value: unknown) => isMoneyString(value) && !value.startsWith("-");

/** 校验后再整体交给页面，避免部分响应进入工资计算和操作界面。 */
export function validatePayrollResources(salary: Salary, projects: Projects, settings: Settings): void {
  if (!salary || !Array.isArray(salary.items) || !Array.isArray(salary.unidentified_pending_orders)
    || !salary.unidentified_pending_orders.every(validIssue)
    || !salary.items.every((row) => row && validId(row.user_id)
      && typeof row.user_name === "string"
      && [row.profit, row.bonus, row.deduction, row.carry, row.gross, row.result, row.next_carry].every(isMoneyString)
      && [row.payable, row.paid, row.remaining].every(nonNegativeMoney)
      && ["DRAFT", "UNPAID", "PARTIAL", "PAID", "SETTLED"].includes(row.status)
      && (row.locked_at === null || typeof row.locked_at === "string")
      && Array.isArray(row.pending_orders) && row.pending_orders.every(validIssue)
      && Array.isArray(row.items) && row.items.every((item) => item && validId(item.id) && typeof item.name === "string"
        && (item.kind === "BONUS" || item.kind === "DEDUCTION") && nonNegativeMoney(item.amount)
        && (item.note == null || typeof item.note === "string"))
      && Array.isArray(row.orders) && row.orders.every((item) => item && validId(item.order_id)
        && typeof item.order_no === "string" && isMoneyString(item.amount) && typeof item.rule === "string")
      && Array.isArray(row.payments) && row.payments.every((item) => item && validId(item.id) && validId(item.pool_id)
        && typeof item.flow_no === "string" && typeof item.occurred_on === "string" && nonNegativeMoney(item.amount)
        && typeof item.operator === "string" && (item.note == null || typeof item.note === "string")))
    || !Array.isArray(projects) || !projects.every((project) => project && Number.isSafeInteger(project.id)
      && typeof project.name === "string" && (project.kind === "BONUS" || project.kind === "DEDUCTION") && typeof project.active === "boolean")
    || !settings || !(settings.payday === null || (Number.isInteger(settings.payday) && settings.payday >= 1 && settings.payday <= 31))) {
    throw new Error("工资数据不完整，请重新加载");
  }
}
