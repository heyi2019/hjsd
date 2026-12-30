import { captureReadScope } from "@/shared/api/client";
import { payrollApi, type PayrollPeriod } from "@/shared/api/payroll.api";
import { createEntryRead } from "@/shared/state/entryRead";
import { validDay } from "../shared/validDay";

function loadResources(month: string, signal?: AbortSignal) {
  return Promise.all([payrollApi.month(month, true, signal), payrollApi.projects(signal)]);
}

const period = createEntryRead<PayrollPeriod>("/funds");
const resources = createEntryRead<Awaited<ReturnType<typeof loadResources>>>("/funds");
let preparedMonth: string | undefined;

// 工资期界由服务端决定。提前查上期，确认日期后才读该期工资，避免按自然月猜测。
export function preparePayrollEntry() {
  if (window.location.hash !== "#/funds?tab=payroll") return;
  const valid = captureReadScope();
  const key = window.history.state?.key;
  const controller = new AbortController();
  const { signal } = controller;
  const current = () => !signal.aborted && valid() && window.history.state?.key === key
    && window.location.hash === "#/funds?tab=payroll";
  const selected = payrollApi.period(undefined, true, signal, true);
  period.offer(selected.then(({ start, end }) => ({ start, end })), current);
  void selected.then(value => {
    if (!current() || !validDay(value?.start) || !validDay(value.end) || value.start > value.end) return;
    preparedMonth = value.start;
    // 旧服务端仅返回期次时，沿用分开查询。合并结果也只交给本次进入。
    const data = value.salary && value.projects
      ? Promise.resolve<[typeof value.salary, typeof value.projects]>([value.salary, value.projects])
      : loadResources(value.start, signal);
    resources.offer(data, current);
  }).catch(() => undefined);
  return () => {
    controller.abort();
    preparedMonth = undefined;
    period.clear();
    resources.clear();
  };
}

export function readPreviousPayrollPeriod(signal: AbortSignal) {
  return period.read(() => payrollApi.period(undefined, true, signal));
}

export function readPayrollResources(month: string, signal: AbortSignal) {
  if (preparedMonth !== month) resources.clear();
  return resources.read(() => loadResources(month, signal));
}
