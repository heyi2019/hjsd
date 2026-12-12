import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 资金对账读取域：对账记录列表。 */
export function useReconciliationResources(active = true) {
  const resource = useFinancePagination(reconciliationsApi.page, active);
  return {
    reconciliations: resource.items,
    reconciliationsReady: resource.ready,
    reconciliationsLoading: resource.loading,
    reconciliationsError: resource.error,
    loadReconciliations: resource.load,
    reconciliationsPaging: resource.paging,
    setReconciliationsPage: resource.setPage,
  };
}
