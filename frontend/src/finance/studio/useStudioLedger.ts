import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { useCallback, useEffect, useRef, useState } from "react";
import { studioExpensesApi } from "../../shared/api/studioExpenses.api";
import { captureApiSession, normalizeError, type NormalizedError } from "../../shared/api/client";
import { STUDIO_EXPENSE_ITEM_SET, STUDIO_INCOME_ITEM_SET } from "../../shared/lib/labels";
import { isDecimalString } from "../../shared/lib/money";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { useActiveReload } from "../../shared/reload/useActiveReload";

export function useStudioLedger(periodState: PeriodState, active: boolean, defaultSize = 10, mobile = false) {
  const [sortDesc, setSortDesc] = useState(true);
  const [settled, setSettled] = useState<{
    key: string;
    currentSession: () => boolean;
    result: Awaited<ReturnType<typeof studioExpensesApi.summary>>;
  }>();
  const expenseResource = useOptionSetResource(STUDIO_EXPENSE_ITEM_SET, periodState.ready && active);
  const incomeResource = useOptionSetResource(STUDIO_INCOME_ITEM_SET, periodState.ready && active);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryInFlight = useRef(false);
  const retrySequence = useLatestRequest();

  const [mobileCategory, setMobileCategory] = useState<string>();
  const [desktopCategory, setDesktopCategory] = useState<string>();
  const [desktopDirection, setDirection] = useState<"IN" | "OUT">();
  const direction = mobile ? undefined : desktopDirection;
  const category = mobile ? mobileCategory : desktopCategory;
  const setCategory = mobile ? setMobileCategory : setDesktopCategory;

  const from = periodState.period?.from ?? "";
  const to = periodState.period?.to ?? "";
  const filterKey = JSON.stringify([from, to, category, direction, sortDesc]);
  const { page, pageSize, onPageChange, setPaging } = useFilterPagination(filterKey, defaultSize);

  const queryKey = JSON.stringify([filterKey, page, pageSize, mobile]);
  const summary = periodState.ready && settled?.key === queryKey && settled.currentSession() ? settled.result : null;

  // 筛选条件变化会重新触发 load；用请求序号丢弃过期响应，避免切类目/改日期后
  // 旧请求后到覆盖新结果（与 useLedgerList 同一范式）。
  const loadSeqRef = useRecoverableQuery(active && periodState.ready);
  const load = useCallback(async () => {
    const seq = loadSeqRef.start();
    const currentSession = captureApiSession();
    setLoading(true);
    try {
      // 明细与已入账汇总一次取回：什么算工作室收支、收入/支出/净额怎么加，全在
      // service.studio_summary 里。前端不再拉两次、不再按 source 过滤、不再 reduce。
      const result = await studioExpensesApi.summary({
        occurred_from: from || undefined,
        occurred_to: to || undefined,
        category,
        ...(direction && { effective_direction: direction }),
        sort_desc: sortDesc,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (!loadSeqRef.isCurrent(seq)) return;
      if (!result || ![result.income, result.expense, result.net].every(isDecimalString)
        || !Number.isSafeInteger(result.count) || result.count < 0 || !Array.isArray(result.items)) {
        throw new Error("工作室收支汇总数据不完整，请重新加载");
      }
      const lastPage = Math.max(1, Math.ceil(result.count / pageSize));
      if (page > lastPage) {
        setPaging({ filterKey, page: lastPage, pageSize });
        return;
      }
      setSettled({ key: queryKey, currentSession, result });
      setError(null);
    } catch (err) {
      if (loadSeqRef.isCurrent(seq)) {
        loadSeqRef.onFailure(seq, err, load);
        setSettled(undefined);
        setError(normalizeError(err));
      }
    } finally {
      if (loadSeqRef.isCurrent(seq)) setLoading(false);
    }
  }, [category, direction, from, to, filterKey, page, pageSize, sortDesc, queryKey]);
  const reloadCurrent = useActiveReload(load, active && periodState.ready);

  useEffect(() => {
    retrySequence.invalidate();
    retryInFlight.current = false;
    setRetrying(false);
    if (periodState.ready && active) {
      setError(null);
      void load();
    }
    return () => { loadSeqRef.invalidate(); };
  }, [load, periodState.ready, active]);

  useEffect(() => () => { retrySequence.invalidate(); }, []);

  const retry = useCallback(() => {
    if (retryInFlight.current) return;
    retryInFlight.current = true;
    const request = retrySequence.start();
    setRetrying(true);
    // 收入和支出使用同一份全量词典，一次刷新即可同时恢复两组科目。
    if (expenseResource.error) expenseResource.retry();
    else if (incomeResource.error) incomeResource.retry();
    void load().finally(() => {
      if (!retrySequence.isCurrent(request)) return;
      retryInFlight.current = false;
      setRetrying(false);
    });
  }, [expenseResource.error, expenseResource.retry, incomeResource.error, incomeResource.retry, load]);

  const combinedError = error ?? expenseResource.error ?? incomeResource.error;
  const waitingForOptions = periodState.ready && active && (expenseResource.options === null || incomeResource.options === null);
  return { sortDesc, setSortDesc, flows: summary?.items ?? [], summary, expenseItems: expenseResource.options ?? [], incomeItems: incomeResource.options ?? [],
    loading: !combinedError && (loading || expenseResource.loading || incomeResource.loading || waitingForOptions), error: combinedError,
    direction, setDirection, category, setCategory, onPageChange, page, pageSize, retry, retrying, reloadCurrent };
}
