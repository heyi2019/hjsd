import { FinanceRecordScope } from "../shared/financeRecordScope";
import { useCallback, useContext, useState } from "react";
import type { CheckState } from "../../shared/api/reconciliations.api";
import { readReconciliationPage } from "./accountCheckEntry";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 资金对账读取域：对账记录列表。 */
export function useReconciliationResources(active = true, pendingAsOf?: string) {
  const recordId = useContext(FinanceRecordScope);
  const { pageSize } = useListDefaults("RECONCILIATIONS", 10, active);
  const [checkState, setCheckState] = useState<CheckState>();
  const [checkAccount, setCheckAccount] = useState<{ id?: number; name?: string; start?: string; end?: string }>();
  const scope = pendingAsOf ? undefined : checkAccount;
  const fetchPage = useCallback(async (params: { limit: number; offset: number }) => {
    const result = await readReconciliationPage(recordId ? { ...params, record_id: recordId } : { ...params, pending_as_of: pendingAsOf, state: pendingAsOf ? undefined : checkState, pool_id: scope?.id, start: scope?.start, end: scope?.end });
    return { ...result, totals: result.totals && { ...result.totals, difference: result.open_difference, aging: result.aging } };
  }, [pendingAsOf, checkState, scope, recordId]);
  const resource = useFinancePagination(fetchPage, active, pageSize);
  return {
    checkAccount: scope, setCheckAccount, checkState: pendingAsOf ? undefined : checkState, setCheckState, checkTotals: resource.totals,
    reconciliations: resource.items,
    reconciliationsReady: resource.ready,
    reconciliationsLoading: resource.loading,
    reconciliationsError: resource.error,
    loadReconciliations: resource.load,
    refreshReconciliations: resource.refresh,
    reconciliationsPaging: resource.paging,
    setReconciliationsPage: resource.setPage,
  };
}
