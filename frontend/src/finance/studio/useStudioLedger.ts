import { useCallback, useEffect, useRef, useState } from "react";
import { studioExpensesApi } from "../../shared/api/studioExpenses.api";
import { optionSetsApi } from "../../shared/api/options.api";
import type { OptionItem } from "../../shared/api/types/common";
import type { Cashflow } from "../../shared/api/types/finance";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { STUDIO_EXPENSE_ITEM_SET } from "../../shared/lib/labels";
import type { PeriodState } from "../../shared/state/businessPeriod";

async function readOptionSet(code: string): Promise<OptionItem[]> {
  const set = await optionSetsApi.get(code);
  return set.options ?? [];
}

export function useStudioLedger(periodState: PeriodState, active: boolean) {
  const [sortDesc, setSortDesc] = useState(true);
  const [flows, setFlows] = useState<Cashflow[]>([]);
  const [summary, setSummary] = useState<{
    income: string;
    expense: string;
    net: string;
    count: number;
  } | null>(null);
  const [expenseItems, setExpenseItems] = useState<OptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);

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
  const loadSeqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      // 明细与已入账汇总一次取回：什么算工作室收支、收入/支出/净额怎么加，全在
      // service.studio_summary 里。前端不再拉两次、不再按 source 过滤、不再 reduce。
      const [, result] = await Promise.all([
        readOptionSet(STUDIO_EXPENSE_ITEM_SET).then((savedItems) => {
          if (seq === loadSeqRef.current) setExpenseItems(savedItems);
        }),
        studioExpensesApi.summary({
          occurred_from: from || undefined,
          occurred_to: to || undefined,
          category,
          sort_desc: sortDesc,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        }),
      ]);
      if (seq !== loadSeqRef.current) return;
      if (![result.income, result.expense, result.net].every((value) =>
        typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value))
        || !Number.isSafeInteger(result.count) || result.count < 0 || !Array.isArray(result.items)) {
        throw new Error("工作室收支汇总数据不完整，请重新加载");
      }
      const lastPage = Math.max(1, Math.ceil(result.count / pageSize));
      if (page > lastPage) {
        setPaging({ filterKey, page: lastPage, pageSize });
        return;
      }
      setFlows(result.items);
      setSummary(result);
      setError(null);
    } catch (err) {
      if (seq === loadSeqRef.current) setError(normalizeError(err));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [category, from, to, filterKey, page, pageSize, sortDesc]);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (periodState.ready && active) void load();
    return () => { loadSeqRef.current += 1; };
  }, [load, periodState.ready, active]);

  return { sortDesc, setSortDesc, flows, summary, expenseItems, loading, error, category, setCategory, filterKey, setPaging, page, pageSize, load, loadRef };
}
