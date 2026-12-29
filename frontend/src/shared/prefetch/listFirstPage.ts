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
  scope: "INSTALLMENT" | "LEDGER" | "INVENTORY" | "CUSTOMER" | "COUNTERPARTY" | "LEAD",
  current: () => boolean,
  mobile: boolean,
  load: (limit: number, sortDesc: boolean) => Promise<unknown>,
) {
  const customViewKey = `erp.${scope.toLowerCase()}.customView`;
  const defaults = readListDefaults(scope);
  // 仅在列表会等待真实配置的入口抢先读默认页。PC 先给已缓存的分页偏好一帧时间。
  const anticipate = mobile || scope === "INVENTORY" || scope === "INSTALLMENT" || scope === "CUSTOMER" || scope === "COUNTERPARTY" || scope === "LEAD";
  let early: Promise<unknown> | undefined;
  let frame: number | undefined;
  function startDefault() {
    if (current()) early = Promise.resolve(load(10, true)).catch(() => undefined);
  }
  if (anticipate && canStartDefaultPage(customViewKey)) {
    if (mobile) startDefault();
    else frame = requestAnimationFrame(startDefault);
  }
  const firstPage = defaults.finally(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
  }).then(({ sortDesc, pageSize }) => {
    if (!current()) return;
    if (anticipate) {
      const standard = pageSize === 10 && sortDesc;
      try {
        if (standard) sessionStorage.removeItem(customViewKey);
        else sessionStorage.setItem(customViewKey, "1");
      } catch {
        // 存储不可用不影响按实际配置加载。
      }
      if (early && standard) return early;
    }
    return load(pageSize, sortDesc);
  });
  await Promise.allSettled([firstPage]);
}
