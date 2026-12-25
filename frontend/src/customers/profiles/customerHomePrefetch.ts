import dayjs from "dayjs";
import { customersApi } from "../../shared/api/customers.api";
import { optionSetsApi } from "../../shared/api/options.api";
import { parseBusinessPeriodOptions } from "../../shared/lib/businessPeriodConfig";
import { today } from "../../shared/lib/format";
import { readListDefaults } from "../../shared/lib/listColumns";
import { currentReportPeriod } from "../../shared/lib/reportPeriod";
import { BUSINESS_PERIOD_CODE } from "../../shared/state/businessPeriod";

/** 只在新会话直达默认客户档案时预取，复用页面的期次与分页请求。 */
export async function prefetchCustomerHome(isCurrent: () => boolean) {
  if (!isCurrent()) return;
  await Promise.allSettled([
    customersApi.summary({ today_date: today() }),
    Promise.all([optionSetsApi.get(BUSINESS_PERIOD_CODE), readListDefaults("CUSTOMER")]).then(([config, defaults]) => {
      if (!isCurrent()) return;
      const period = currentReportPeriod(dayjs(), parseBusinessPeriodOptions(config?.options));
      return customersApi.page({
        created_from: period.from,
        created_to: period.to,
        limit: defaults.pageSize,
        offset: 0,
        ...(defaults.sortDesc ? {} : { sort_desc: false }),
      });
    }),
  ]);
}
