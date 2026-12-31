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
  // 同一批后台任务先让库存独占读取窗口，随后再并行准备台账和资金。主动点击不走此队列。
  const inventory = (business || entries.includes("inventory")) && can("inventory.read")
    ? firstPage("INVENTORY").catch(() => undefined) : undefined;
  async function afterInventory() {
    if (inventory) await inventory;
    if (!current()) return;
    await Promise.allSettled([
      (business || entries.includes("ledger")) && can("order.read") && firstPage("LEDGER"),
      entries.includes("funds") && can("finance.overview.read") && prefetchOverviewPreview(current),
    ]);
  }
  await Promise.allSettled([
    afterInventory(),
    entries.includes("customers") && can("customer.read") && firstPage("CUSTOMER"),
  ]);
}
