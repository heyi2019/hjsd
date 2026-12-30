import { captureReadScope } from "@/shared/api/client";
import { workbenchApi, type WorkbenchSummary } from "@/shared/api/workbench.api";
import { createEntryRead } from "@/shared/state/entryRead";

export const summaryEntry = createEntryRead<WorkbenchSummary>("/workbench");

// 服务端按工作室配置确定当期。页面拿到期间后仍须核对，不能将默认汇总用于其他期间。
export function prepareSummaryEntry() {
  if (window.location.hash !== "#/workbench") return;
  if (summaryEntry.hasCurrent()) return summaryEntry.clear;
  const current = captureReadScope();
  summaryEntry.offer(workbenchApi.summary(undefined), current);
  return summaryEntry.clear;
}
