import { FinanceRecordScope } from "../shared/financeRecordScope";
import { useCallback, useContext, useState } from "react";
import { depositsApi } from "../../shared/api/deposits.api";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useFinancePagination } from "../shared/useFinancePagination";

/** 押金读取域：押金占用列表。 */
export function useDepositResources(active = true, fromOverview = false, poolId?: number) {
  const recordId = useContext(FinanceRecordScope);
  const { pageSize } = useListDefaults("DEPOSITS", 10, active);
  const [outstanding, setOutstanding] = useState(fromOverview);
  const [sort, setSort] = useState("date");
  const [due, setDue] = useState("");
  const fetchPage = useCallback((params: { limit: number; offset: number }) =>
    depositsApi.page(recordId ? { ...params, record_id: recordId } : outstanding ? { ...params, pool_id: poolId, outstanding_only: true, by_amount: sort === "amount", by_due: sort === "due", due: due || undefined } : params), [outstanding, sort, due, poolId, recordId]);
  const resource = useFinancePagination(fetchPage, active, pageSize);
  return {
    outstanding, setOutstanding, sort, setSort, due, setDue,
    deposits: resource.items,
    depositTotals: resource.totals,
    depositsReady: resource.ready,
    depositsLoading: resource.loading,
    depositsError: resource.error,
    loadDeposits: resource.load,
    refreshDeposits: resource.refresh,
    depositsPaging: resource.paging,
    setDepositsPage: resource.setPage,
  };
}
