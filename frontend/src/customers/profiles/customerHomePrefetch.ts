import { customersApi } from "../../shared/api/customers.api";
import { today } from "../../shared/lib/format";
import { readListDefaults } from "@/shared/lib/lists/listColumns";

/** 只在新会话直达默认客户档案时预取，按全部创建日期和列表默认分页预取。 */
export async function prefetchCustomerHome(isCurrent: () => boolean) {
  if (!isCurrent()) return;
  await Promise.allSettled([
    customersApi.summary({ today_date: today() }),
    readListDefaults("CUSTOMER").then((defaults) => {
      if (!isCurrent()) return;
      return customersApi.page({
        limit: defaults.pageSize,
        offset: 0,
        ...(defaults.sortDesc ? {} : { sort_desc: false }),
      });
    }),
  ]);
}
