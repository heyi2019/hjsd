import { ordersApi } from "@/shared/api/orders-api/orders";
import { readListDefaults } from "@/shared/lib/lists/listColumns";

// 仅为直达无筛选的默认台账提前读取。和页面共用 GET 合并、会话隔离及写入失效。
export async function prefetchLedgerEntry(current: () => boolean) {
  if (!current()) return;
  const filters = { mine: false };
  const firstPage = readListDefaults("LEDGER").then(({ sortDesc, pageSize }) => {
    if (!current()) return;
    return ordersApi.listPage({ ...filters, sort_desc: sortDesc, limit: pageSize, offset: 0 });
  });
  await Promise.allSettled([firstPage, ordersApi.ledgerSummary(filters)]);
}
