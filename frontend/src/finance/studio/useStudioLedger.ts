import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { studioExpensesApi } from "../../shared/api/studioExpenses.api";
import type { Cashflow } from "../../shared/api/types/finance";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { STUDIO_EXPENSE_ITEM_SET, STUDIO_INCOME_ITEM_SET } from "../../shared/lib/labels";
import { isDecimalString } from "../../shared/lib/money";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { useMountedRef } from "../../shared/hooks/useMountedRef";

export function useStudioLedger(periodState: PeriodState, active: boolean) {
  const [sortDesc, setSortDesc] = useState(true);
  const [summary, setSummary] = useState<{
    income: string;
    expense: string;
    net: string;
    count: number;
    items: Cashflow[];
  } | null>(null);
  const expenseResource = useOptionSetResource(STUDIO_EXPENSE_ITEM_SET, periodState.ready && active);
  const incomeResource = useOptionSetResource(STUDIO_INCOME_ITEM_SET, periodState.ready && active);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);
  const [retrying, setRetrying] = useState(false);
  const mounted = useMountedRef();
  const retryInFlight = useRef(false);
  const retrySequence = useRef(0);

  const [category, setCategory] = useState<string | undefined>(undefined);

  const from = periodState.period?.from ?? "";
  const to = periodState.period?.to ?? "";
  const filterKey = JSON.stringify([from, to, category, sortDesc]);
  const [paging, setPaging] = useState({ filterKey, page: 1, pageSize: 10 });
  const page = paging.filterKey === filterKey ? paging.page : 1;
  const pageSize = paging.pageSize;

  useEffect(() => {
    setPaging((current) => current.filterKey === filterKey ? current : { ...current, filterKey, page: 1 });
  }, [filterKey]);

  // 筛选条件变化会重新触发 load；用请求序号丢弃过期响应，避免切类目/改日期后
  // 旧请求后到覆盖新结果（与 useLedgerList 同一范式）。
  const loadSeqRef = useRecoverableQuery(active && periodState.ready);
  const load = useCallback(async () => {
    const seq = loadSeqRef.start();
    setLoading(true);
    try {
      // 明细与已入账汇总一次取回：什么算工作室收支、收入/支出/净额怎么加，全在
      // service.studio_summary 里。前端不再拉两次、不再按 source 过滤、不再 reduce。
      const result = await studioExpensesApi.summary({
        occurred_from: from || undefined,
        occurred_to: to || undefined,
        category,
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
      setSummary(result);
      setError(null);
    } catch (err) {
      if (loadSeqRef.isCurrent(seq)) {
        loadSeqRef.onFailure(seq, err, load);
        setError(normalizeError(err));
      }
    } finally {
      if (loadSeqRef.isCurrent(seq)) setLoading(false);
    }
  }, [category, from, to, filterKey, page, pageSize, sortDesc]);
  const loadRef = useRef(load);
  const reloadReady = useRef(false);
  useLayoutEffect(() => { reloadReady.current = active && periodState.ready; }, [active, periodState.ready]);
  loadRef.current = () => mounted.current && reloadReady.current ? load() : Promise.resolve();

  useEffect(() => {
    retrySequence.current += 1;
    retryInFlight.current = false;
    setRetrying(false);
    if (periodState.ready && active) {
      setError(null);
      void load();
    }
    return () => { loadSeqRef.invalidate(); };
  }, [load, periodState.ready, active]);

  useEffect(() => () => { retrySequence.current += 1; }, []);

  const retry = useCallback(() => {
    if (retryInFlight.current) return;
    retryInFlight.current = true;
    const request = ++retrySequence.current;
    setRetrying(true);
    if (expenseResource.error) expenseResource.retry();
    if (incomeResource.error) incomeResource.retry();
    void load().finally(() => {
      if (request !== retrySequence.current) return;
      retryInFlight.current = false;
      setRetrying(false);
    });
  }, [expenseResource.error, expenseResource.retry, incomeResource.error, incomeResource.retry, load]);

  const combinedError = error ?? expenseResource.error ?? incomeResource.error;
  const waitingForOptions = periodState.ready && active && (expenseResource.options === null || incomeResource.options === null);
  return { sortDesc, setSortDesc, flows: summary?.items ?? [], summary, expenseItems: expenseResource.options ?? [], incomeItems: incomeResource.options ?? [],
    loading: !combinedError && (loading || expenseResource.loading || incomeResource.loading || waitingForOptions), error: combinedError,
    category, setCategory, filterKey, setPaging, page, pageSize, retry, retrying, loadRef };
}
