import { readListDefaults } from "@/shared/lib/lists/listColumns";

// 只记本标签页是否遇到过自定义配置，不存账号和业务数据。
function canStartDefaultPage(customViewKey: string) {
  try {
    return !sessionStorage.getItem(customViewKey);
  } catch {
    return false;
  }
}

/** 预取只填充参数完全匹配的 GET 缓存。页面仍等真实配置就绪后再读取。 */
export async function prefetchListFirstPage(
  scope: "LEDGER" | "INVENTORY",
  current: () => boolean,
  mobile: boolean,
  load: (limit: number, sortDesc: boolean) => Promise<unknown>,
) {
  const customViewKey = `erp.${scope.toLowerCase()}.customView`;
  const defaults = readListDefaults(scope);
  const early = mobile && canStartDefaultPage(customViewKey);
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
  await Promise.allSettled([early && load(10, true), firstPage]);
}
