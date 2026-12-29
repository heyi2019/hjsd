import { captureReadScope } from "@/shared/api/client";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { createEntryRead } from "@/shared/state/entryRead";

const check = createEntryRead<Awaited<ReturnType<typeof reconciliationsApi.internalCheck>>>("/funds");
const page = createEntryRead<Awaited<ReturnType<typeof reconciliationsApi.page>>>("/funds");
let firstPage: { limit?: number } | undefined;

// 自动核对不依赖账户列表。直达时并行发起，仍由面板在账户初始化结束后校验和展示。
export function prepareAccountCheckEntry() {
  if (window.location.hash !== "#/funds?tab=reconciliations") return;
  const valid = captureReadScope();
  const key = window.history.state?.key;
  const current = () => valid() && window.history.state?.key === key && window.location.hash === "#/funds?tab=reconciliations";
  check.offer(reconciliationsApi.internalCheck(), current);
  const pending: { limit?: number } = {};
  firstPage = pending;
  void import("@/shared/lib/lists/listColumns").then(async ({ readListDefaults }) => {
    if (!current() || firstPage !== pending) return;
    const { pageSize } = await readListDefaults("RECONCILIATIONS");
    // 配置返回较晚时，已接手的面板负责按当前查询条件加载。
    if (!current() || firstPage !== pending) return;
    pending.limit = pageSize;
    page.offer(reconciliationsApi.page({ limit: pageSize, offset: 0 }), current);
  }).catch(() => undefined);
  return () => {
    firstPage = undefined;
    page.clear();
    check.clear();
  };
}

export function readAccountCheck() {
  return check.read(() => reconciliationsApi.internalCheck());
}

export function readReconciliationPage(params: Parameters<typeof reconciliationsApi.page>[0]) {
  const { limit, offset, ...filters } = params;
  const pending = firstPage;
  firstPage = undefined;
  if (pending?.limit !== limit || offset !== 0 || Object.values(filters).some(value => value != null)) page.clear();
  return page.read(() => reconciliationsApi.page(params));
}
