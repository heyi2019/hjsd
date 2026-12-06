import type { payrollApi } from "../../shared/api/payroll.api";
import { isMoneyString } from "../../shared/lib/money";

type Salary = Awaited<ReturnType<typeof payrollApi.month>>;
type Projects = Awaited<ReturnType<typeof payrollApi.projects>>;
type Settings = Awaited<ReturnType<typeof payrollApi.settings>>;

/** 校验后再整体交给页面，避免部分响应进入工资计算和操作界面。 */
export function validatePayrollResources(salary: Salary, projects: Projects, settings: Settings): void {
  const nonNegativeMoney = (value: unknown) => isMoneyString(value) && !value.startsWith("-");
  if (!salary || !Array.isArray(salary.items) || !Array.isArray(salary.unidentified_pending_orders)
    || !salary.items.every((row) => row && Number.isSafeInteger(row.user_id) && row.user_id > 0
      && typeof row.user_name === "string"
      && [row.payable, row.paid, row.remaining].every(nonNegativeMoney)
      && Array.isArray(row.pending_orders) && Array.isArray(row.items) && Array.isArray(row.orders) && Array.isArray(row.payments))
    || !Array.isArray(projects) || !projects.every((project) => project && Number.isSafeInteger(project.id)
      && typeof project.name === "string" && (project.kind === "BONUS" || project.kind === "DEDUCTION") && typeof project.active === "boolean")
    || !settings || !(settings.payday === null || (Number.isInteger(settings.payday) && settings.payday >= 1 && settings.payday <= 31))) {
    throw new Error("工资数据不完整，请重新加载");
  }
}
