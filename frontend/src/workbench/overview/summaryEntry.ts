import { captureReadScope } from "@/shared/api/client";
import { workbenchApi, type WorkbenchSummary } from "@/shared/api/workbench.api";
import { createEntryRead } from "@/shared/state/entryRead";

export const summaryEntry = createEntryRead<WorkbenchSummary>("/workbench");

// 只协调冷启动的请求顺序，不额外保存汇总数据。慢网下消息最多让行 150ms。
let pendingSummary: Promise<void> | undefined;
export function summaryHeadStart() {
  return summaryEntry.hasCurrent() ? pendingSummary : undefined;
}

// 服务端按工作室配置确定当期。页面拿到期间后仍须核对，不能将默认汇总用于其他期间。
export function prepareSummaryEntry() {
  if (window.location.hash !== "#/workbench") return;
  if (summaryEntry.hasCurrent()) return summaryEntry.clear;
  const current = captureReadScope();
  const request = workbenchApi.summary(undefined);
  summaryEntry.offer(request, current);
  const headStart = new Promise<void>(resolve => {
    const timer = window.setTimeout(resolve, 150);
    const finish = () => {
      window.clearTimeout(timer);
      resolve();
    };
    void request.then(finish, finish);
  });
  pendingSummary = headStart;
  void headStart.then(() => {
    if (pendingSummary === headStart) pendingSummary = undefined;
  });
  return summaryEntry.clear;
}
