import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import { useListDefaults } from "@/shared/lib/listColumns";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 资金对账读取域：对账记录列表。 */
export function useReconciliationResources(active = true) {
  const { pageSize } = useListDefaults("RECONCILIATIONS");
  const resource = useFinancePagination(reconciliationsApi.page, active, pageSize);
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
