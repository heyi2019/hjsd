import dayjs from "dayjs";
import { loadOptionSets } from "@/shared/lib/optionSetsStore";
import { parseBusinessPeriodOptions } from "@/shared/lib/businessPeriodConfig";
import { currentReportPeriod } from "@/shared/lib/reportPeriod";
import { BUSINESS_PERIOD_CODE } from "@/shared/state/businessPeriod";
import { readListDefaults, useListDefaults } from "@/shared/lib/listColumns";
import { useCustomerListRefresh } from "../shared/useCustomerListRefresh";
import { useCallback, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { counterpartiesApi } from "../../shared/api/counterparties.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "../../shared/lib/pageResponse";

/** 仅直达无筛选的合作方首页时使用，沿用登录期词典和列表默认值。 */
export async function prefetchCounterparties(current: () => boolean) {
  if (!current()) return;
  const [sets, defaults] = await Promise.all([loadOptionSets(), readListDefaults("COUNTERPARTY")]);
  if (!current()) return;
  const period = currentReportPeriod(dayjs(), parseBusinessPeriodOptions(sets[BUSINESS_PERIOD_CODE]));
  await counterpartiesApi.page({
    created_from: period.from, created_to: period.to,
    ...(defaults.sortDesc ? {} : { sort_desc: false }),
    limit: defaults.pageSize, offset: 0,
  });
}

export function useCounterpartyList(active: boolean, createdPeriod?: { from: string; to: string } | null) {
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [creatorFilter, setCreatorFilter] = useState<string[]>([]);
  const [rows, setRows] = useState<Counterparty[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [counts, setCounts] = useState<{ history?: number; month?: number; today?: number }>({});
  const [total, setTotal] = useState(0);
  const { sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("COUNTERPARTY");
  const [page, setPage] = useState(1);
  const request = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const loadList = useCallback(async () => {
    if (!mounted.current) return;
    const token = request.start();
    setLoading(true);
    try {
      const result = await counterpartiesApi.page({
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(creatorFilter.length > 0 ? { created_by: creatorFilter } : {}),
        ...(createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {}),
        ...(sortDesc ? {} : { sort_desc: false }),
        limit: pageSize, offset: (page - 1) * pageSize,
      });
      if (!mounted.current || !request.isCurrent(token)) return;
      assertPageResponse(result);
      if (!result.items.length && page > 1 && (page - 1) * pageSize >= result.total) {
        setPage(Math.max(1, Math.ceil(result.total / pageSize)));
        return;
      }
      setRows(result.items);
      setTotal(result.total);
      setCounts({ history: result.total_count, month: result.month_count, today: result.today_count });
      setError(null);
    } catch (err) {
      request.onFailure(token, err, loadList);
      if (mounted.current && request.isCurrent(token)) setError(normalizeError(err));
    } finally {
      if (mounted.current && request.isCurrent(token)) setLoading(false);
    }
  }, [creatorFilter, keyword, page, pageSize, sortDesc, statusFilter, createdPeriod?.from, createdPeriod?.to, request, mounted]);

  const load = useCustomerListRefresh({
    active, page, setPage, loadList, listRequest: request,
    resetKey: JSON.stringify([createdPeriod?.from, createdPeriod?.to]),
  });

  const { today, month, history } = counts;
  const invalidCounts = (history !== undefined && (!Number.isSafeInteger(history) || history < total))
    || [today, month].some(value => value !== undefined
      && (!Number.isSafeInteger(value) || value < 0 || (history !== undefined && value > history)))
    || (today !== undefined && month !== undefined && today > month);
  const countsError = invalidCounts && !loading && !error
    ? { message: "合作方新增统计异常，请重新加载" } : null;

  return {
    countsError, statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter, setCreatorFilter,
    rows, total, counts, loading, error, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, load,
  };
}
