import { captureReadScope } from "@/shared/api/client";
import { payrollApi } from "@/shared/api/payroll.api";
import { createEntryRead } from "@/shared/state/entryRead";

const period = createEntryRead<Awaited<ReturnType<typeof payrollApi.period>>>("/funds");

// 期界、工资和项目随同一份响应交接，切页或切换工作室后一起失效。
export function preparePayrollEntry() {
  if (window.location.hash !== "#/funds?tab=payroll") return;
  const valid = captureReadScope();
  const key = window.history.state?.key;
  const controller = new AbortController();
  const { signal } = controller;
  const current = () => !signal.aborted && valid() && window.history.state?.key === key
    && window.location.hash === "#/funds?tab=payroll";
  period.offer(payrollApi.period(undefined, true, signal, true), current);
  return () => {
    controller.abort();
    period.clear();
  };
}

export function readPreviousPayrollPeriod(signal: AbortSignal) {
  return period.read(() => payrollApi.period(undefined, true, signal));
}
