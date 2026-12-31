import { captureReadScope } from "@/shared/api/client";
import { workbenchApi, type WorkbenchSummary } from "@/shared/api/workbench.api";
import { boundedWait, createEntryRead } from "@/shared/state/entryRead";

export const summaryEntry = createEntryRead<WorkbenchSummary>("/workbench");

// 时段和凭证最多让行 150ms。收件箱查询较重，优先等汇总结束，慢网最多等 300ms。
let pendingSummary: { initial: Promise<void>; inbox: Promise<void>; current: () => boolean } | undefined;
export function summaryHeadStart() {
  return pendingSummary?.current() ? pendingSummary.initial : undefined;
}

export function inboxSummaryHeadStart() {
  return pendingSummary?.current() ? pendingSummary.inbox : undefined;
}

// 服务端按工作室配置确定当期。页面拿到期间后仍须核对，不能将默认汇总用于其他期间。
export function prepareSummaryEntry() {
  if (window.location.hash !== "#/workbench") return;
  if (summaryEntry.hasCurrent()) return summaryEntry.clear;
  const current = captureReadScope();
  const request = workbenchApi.summary(undefined);
  summaryEntry.offer(request, current);
  const href = window.location.href;
  const pending = {
    initial: boundedWait(request, 150),
    inbox: boundedWait(request, 300),
    current: () => current() && window.location.href === href,
  };
  pendingSummary = pending;
  void pending.inbox.then(() => {
    if (pendingSummary === pending) pendingSummary = undefined;
  });
  return summaryEntry.clear;
}
