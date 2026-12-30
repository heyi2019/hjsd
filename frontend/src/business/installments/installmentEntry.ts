import { captureReadScope } from "@/shared/api/client";
import { readListDefaults } from "@/shared/lib/lists/listColumns";
import { createEntryRead } from "@/shared/state/entryRead";
import { installmentsApi, type InstallmentListParams } from "@/shared/api/installments.api";

const path = "/business/collections";
const page = createEntryRead<Awaited<ReturnType<typeof installmentsApi.page>>>(path);
const totals = createEntryRead<Awaited<ReturnType<typeof installmentsApi.totals>>>(path);
let pageVersion = 0;
let prepared: { pageSize: number; sortDesc: boolean } | undefined;

// 仅交接本次路由的无筛选首屏。列表和合计独立接手，组件先发起请求时取消对应的预读。
export async function prepareInstallmentTab() {
  if (window.location.hash !== "#" + path) return;
  const valid = captureReadScope();
  const key = window.history.state?.key;
  const current = () => valid() && window.location.hash === "#" + path && window.history.state?.key === key;
  const listId = ++pageVersion;
  const filters = { contract_type: "STOCK_SALE" };
  totals.offer(installmentsApi.totals(filters), current);
  const defaults = await readListDefaults("INSTALLMENT");
  if (listId !== pageVersion || !current()) return;
  prepared = defaults;
  page.offer(installmentsApi.page({ ...filters, limit: defaults.pageSize, offset: 0, sort_desc: defaults.sortDesc }), current);
}

function standard(query: InstallmentListParams) {
  return query.contract_type === "STOCK_SALE" && !query.status && !query.keyword && !query.inst_no
    && query.order_id == null && !query.trade_date_from && !query.trade_date_to;
}

export function readContractPage(query: Parameters<typeof installmentsApi.page>[0]) {
  pageVersion++;
  if (!standard(query) || query.offset !== 0 || query.limit !== prepared?.pageSize || query.sort_desc !== prepared.sortDesc) page.clear();
  return page.read(() => installmentsApi.page(query));
}

export function readContractTotals(query: InstallmentListParams) {
  if (!standard(query)) totals.clear();
  return totals.read(() => installmentsApi.totals(query));
}
