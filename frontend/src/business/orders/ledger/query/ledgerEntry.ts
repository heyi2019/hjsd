import { ordersApi } from "@/shared/api/orders-api/orders";
import { prefetchListFirstPage } from "@/shared/prefetch/listFirstPage";

export async function prefetchLedgerEntry(current: () => boolean, { mine = false, mobile = false } = {}) {
  if (!current()) return;
  const filters = { mine };
  const load = (limit: number, sort_desc: boolean) =>
    ordersApi.listPage({ ...filters, sort_desc, limit, offset: 0 });
  await Promise.allSettled([prefetchListFirstPage("LEDGER", current, mobile, load), ordersApi.ledgerSummary(filters)]);
}
