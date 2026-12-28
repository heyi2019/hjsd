import { ordersApi } from "@/shared/api/orders-api/orders";
import { readListDefaults } from "@/shared/lib/lists/listColumns";

// 只记本标签页是否遇到过自定义配置，不存账号和订单数据。
const customViewKey = "erp.ledger.customView";

function canStartDefaultPage() {
  try {
    return !sessionStorage.getItem(customViewKey);
  } catch {
    return false;
  }
}

export async function prefetchLedgerEntry(current: () => boolean, { mine = false, mobile = false } = {}) {
  if (!current()) return;
  const filters = { mine };
  const load = (limit: number, sort_desc: boolean) =>
    ordersApi.listPage({ ...filters, sort_desc, limit, offset: 0 });
  const defaults = readListDefaults("LEDGER");
  // 预取只填充参数完全匹配的 GET 缓存。页面仍等真实配置就绪后再读取。
  const early = mobile && canStartDefaultPage();
  const firstPage = defaults.then(({ sortDesc, pageSize }) => {
    if (!current()) return;
    if (mobile) {
      const standard = pageSize === 10 && sortDesc;
      try {
        if (standard) sessionStorage.removeItem(customViewKey);
        else sessionStorage.setItem(customViewKey, "1");
      } catch {
        // 存储不可用不影响按实际配置加载。
      }
      if (early && standard) return;
    }
    return load(pageSize, sortDesc);
  });
  await Promise.allSettled([early && load(10, true), firstPage, ordersApi.ledgerSummary(filters)]);
}
