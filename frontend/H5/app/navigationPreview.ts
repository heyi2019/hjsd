import { prefetchOverviewPreview } from "@/finance/overview/overviewEntry";
import { customersApi } from "@/shared/api/customers.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { stocksApi } from "@/shared/api/stocks.api";
import { resolveListDefaults } from "@/shared/lib/lists/listColumns";

// 不发布后台读取的配置。实际页面仍按自己的完整查询键读取。
export async function prefetchMobileNavigation(
  entries: string[], can: (code: string) => boolean, current: () => boolean,
) {
  if (!current()) return;
  async function firstPage(scope: "INVENTORY" | "LEDGER" | "CUSTOMER") {
    const config = (await listColumnsApi.all(scope)).find(item => item.code === scope);
    if (!current()) return;
    const { pageSize: limit, sortDesc } = resolveListDefaults(config?.view, 10);
    if (scope === "INVENTORY") return stocksApi.inventoryLedger({ sort_desc: sortDesc, limit, offset: 0 });
    if (scope === "LEDGER") return ordersApi.listPage({ mine: false, sort_desc: sortDesc, limit, offset: 0 });
    return customersApi.page({ limit, offset: 0, ...(sortDesc ? {} : { sort_desc: false }) }, { minFreshMs: 1000 });
  }

  const business = entries.includes("business");
  await Promise.allSettled([
    (business || entries.includes("inventory")) && can("inventory.read") && firstPage("INVENTORY"),
    (business || entries.includes("ledger")) && can("order.read") && firstPage("LEDGER"),
    entries.includes("customers") && can("customer.read") && firstPage("CUSTOMER"),
    entries.includes("funds") && can("finance.overview.read") && prefetchOverviewPreview(current),
  ]);
}
