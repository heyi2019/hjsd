import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { leadsApi } from "@/shared/api/leads.api";
import { today } from "@/shared/lib/format";
import { prefetchListFirstPage } from "@/shared/prefetch/listFirstPage";

/** 仅预取授权、无筛选入口。与实际列表使用相同参数，复用账号和团队隔离的 GET。 */
export async function prefetchCustomerEntry(
  scope: "CUSTOMER" | "COUNTERPARTY" | "LEAD", current: () => boolean, mobile: boolean,
) {
  if (!current()) return;
  const api = { CUSTOMER: customersApi, COUNTERPARTY: counterpartiesApi, LEAD: leadsApi }[scope];
  await Promise.allSettled([
    prefetchListFirstPage(scope, current, mobile, (limit, desc) => api.page({
      limit, offset: 0, ...(desc ? {} : { sort_desc: false }),
    })),
    scope === "CUSTOMER" ? customersApi.summary({ today_date: today() })
      : scope === "LEAD" ? leadsApi.summary({}) : undefined,
  ]);
}
