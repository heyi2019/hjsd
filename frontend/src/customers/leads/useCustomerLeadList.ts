import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { leadsApi } from "../../shared/api/customers.api";
import type { Lead, LeadSummary } from "../../shared/api/types/customers";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "../../shared/lib/pageResponse";

export function useCustomerLeadList(active: boolean, createdPeriod?: { from: string; to: string } | null) {
  const [rows, setRows] = useState<Lead[]>([]);
  const [summary, setSummary] = useState<LeadSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [sortDesc, setSortDesc] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const listRequest = useRecoverableQuery(active);
  const summaryRequest = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const loadList = useCallback(async () => {
    if (!mounted.current) return;
    const request = listRequest.start();
    setLoading(true);
    const dates = createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {};
    try {
      const result = await leadsApi.page({ ...dates, ...(keyword.trim() ? { keyword: keyword.trim() } : {}), ...(sortDesc ? {} : { sort_desc: false }), limit: pageSize, offset: (page - 1) * pageSize });
      if (!mounted.current || !listRequest.isCurrent(request)) return;
      assertPageResponse(result);
      if (!result.items.length && page > 1 && (page - 1) * pageSize >= result.total) {
        setPage(Math.max(1, Math.ceil(result.total / pageSize)));
        return;
      }
      setRows(result.items);
      setTotal(result.total);
      setError(null);
    } catch (err) {
      listRequest.onFailure(request, err, loadList);
      if (mounted.current && listRequest.isCurrent(request)) setError(normalizeError(err));
    } finally {
      if (mounted.current && listRequest.isCurrent(request)) setLoading(false);
    }
  }, [keyword, page, pageSize, sortDesc, createdPeriod?.from, createdPeriod?.to, listRequest, mounted]);

  const loadSummary = useCallback(async () => {
    if (!mounted.current) return;
    const request = summaryRequest.start();
    setSummaryLoading(true);
    setSummaryError(null);
    const dates = createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {};
    try {
      const result = await leadsApi.summary({ ...dates, ...(keyword.trim() ? { keyword: keyword.trim() } : {}) });
      if (!result || !Number.isSafeInteger(result.total_count) || result.total_count < 0
          || !Number.isSafeInteger(result.open_count) || result.open_count < 0
          || result.open_count > result.total_count) {
        throw new Error("客户需求统计数据不完整，请重新加载");
      }
      if (mounted.current && summaryRequest.isCurrent(request)) setSummary(result);
    } catch (err) {
      summaryRequest.onFailure(request, err, loadSummary);
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryError(normalizeError(err));
    } finally {
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryLoading(false);
    }
  }, [keyword, createdPeriod?.from, createdPeriod?.to, summaryRequest, mounted]);

  const latestLoad = useRef<() => Promise<void>>(async () => {});
  latestLoad.current = async () => { if (active) await Promise.all([loadList(), loadSummary()]); };
  const load = useCallback(() => latestLoad.current(), []);
  const resetKey = JSON.stringify([createdPeriod?.from, createdPeriod?.to]);
  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    if (!active) return;
    if (previousResetKey.current !== resetKey) {
      previousResetKey.current = resetKey;
      if (page !== 1) { setPage(1); return; }
    }
    void loadList();
    return listRequest.invalidate;
  }, [active, loadList, page, resetKey, listRequest]);
  useEffect(() => {
    if (!active) return;
    void loadSummary();
    return summaryRequest.invalidate;
  }, [active, loadSummary, summaryRequest]);

  return {
    rows, total, summary, loading, summaryLoading, error, summaryError,
    searchInput, setSearchInput, keyword, setKeyword, sortDesc, setSortDesc,
    page, setPage, pageSize, setPageSize, setError, load, loadList, loadSummary,
  };
}
