import { depositsApi } from "../../shared/api/deposits.api";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 押金读取域：押金占用列表。 */
export function useDepositResources(active = true) {
  const resource = useFinancePagination(depositsApi.page, active);
  return {
    deposits: resource.items,
    depositsReady: resource.ready,
    depositsLoading: resource.loading,
    depositsError: resource.error,
    loadDeposits: resource.load,
    depositsPaging: resource.paging,
    setDepositsPage: resource.setPage,
  };
}
