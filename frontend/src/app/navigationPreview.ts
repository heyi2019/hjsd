import { prefetchOverviewPreview } from "@/finance/overview/overviewEntry";
import { customersApi } from "@/shared/api/customers.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { stocksApi } from "@/shared/api/stocks.api";
import { resolveListDefaults } from "@/shared/lib/lists/listColumns";

// 不发布后台读取的配置。实际页面仍按自己的完整查询键读取。
export async function prefetchNavigation(
  entries: string[], can: (code: string) => boolean, current: () => boolean,
) {
  if (!current()) return;
  async function firstPage(scope: "INVENTORY" | "LEDGER" | "CUSTOMER") {
    const config = (await listColumnsApi.all(scope)).find(item => item.code === scope);
    if (!current()) return;
    const { pageSize: limit, sortDesc } = resolveListDefaults(config?.view, 10);
    if (scope === "INVENTORY") return stocksApi.inventoryLedger({ sort_desc: sortDesc, limit, offset: 0 });
    if (scope === "LEDGER") return ordersApi.listPage({ mine: false, sort_desc: sortDesc, limit, offset: 0 });
    return customersApi.page({ limit, offset: 0, ...(sortDesc ? {} : { sort_desc: false }) }, { minFreshMs: 250 });
  }

  const business = entries.includes("business");
  // 后台先准备默认库存。期间切页或权限失效就不再启动订单台账，主动点击仍直接查询。
  async function prepareBusiness() {
    if ((business || entries.includes("inventory")) && can("inventory.read")) {
      await firstPage("INVENTORY").catch(() => undefined);
    }
    if (current() && (business || entries.includes("ledger")) && can("order.read")) await firstPage("LEDGER");
  }
  await Promise.allSettled([
    prepareBusiness(),
    entries.includes("customers") && can("customer.read") && firstPage("CUSTOMER"),
    entries.includes("funds") && can("finance.overview.read") && prefetchOverviewPreview(current),
  ]);
}
