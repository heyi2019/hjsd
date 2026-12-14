import { depositsApi } from "../../shared/api/deposits.api";
import { useListDefaults } from "@/shared/lib/listColumns";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 押金读取域：押金占用列表。 */
export function useDepositResources(active = true) {
  const { pageSize } = useListDefaults("DEPOSITS");
  const resource = useFinancePagination(depositsApi.page, active, pageSize);
  return {
    deposits: resource.items,
    depositTotals: resource.totals,
    depositsReady: resource.ready,
    depositsLoading: resource.loading,
    depositsError: resource.error,
    loadDeposits: resource.load,
    depositsPaging: resource.paging,
    setDepositsPage: resource.setPage,
  };
}
