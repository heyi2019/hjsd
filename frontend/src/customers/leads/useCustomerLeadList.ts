import { useListResume } from "@/shared/reload/useListResume";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useCustomerListRefresh } from "../shared/list/useCustomerListRefresh";
import { useCallback, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { leadsApi } from "../../shared/api/leads.api";
import type { Lead, LeadTodo, LeadSummary } from "../../shared/api/types/customers";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";

export function useCustomerLeadList(active: boolean, createdPeriod?: { from: string; to: string } | null) {
  const [rows, setRows] = useState<Lead[]>([]);
  const [summary, setSummary] = useState<LeadSummary | null>(null);
  // 列配置就绪到首个请求启动之间保持加载态，避免短暂渲染空列表。
  const [loading, setLoading] = useState(true);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const { ready: defaultsReady, sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("LEAD");
  const [page, setPage] = useState(1);
  const [todo, setTodo] = useState<LeadTodo>();
  const [openOnly, setOpenOnly] = useState(false);
  const listRequest = useRecoverableQuery(active);
  const summaryRequest = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const beginList = useListResume(active);
  const beginSummary = useListResume(active);
  const loadList = useCallback(async () => {
    if (!defaultsReady || !mounted.current) return;
    const { token: request, signal } = listRequest.startRead();
    const dates = todo ? { todo } : createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {};
    const params = {
      ...dates,
      ...(openOnly ? { status: "OPEN" } : {}),
      ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
      ...(sortDesc ? {} : { sort_desc: false }),
      limit: pageSize, offset: (page - 1) * pageSize,
    };
    const display = beginList(params);
    setLoading(!display.resume);
    try {
      const result = await leadsApi.page(params, { signal });
      if (!mounted.current || !listRequest.isCurrent(request)) return;
      assertPageResponse(result);
      if (!result.items.length && page > 1 && (page - 1) * pageSize >= result.total) {
        setPage(Math.max(1, Math.ceil(result.total / pageSize)));
        return;
      }
      display.commit();
      setRows(result.items);
      setTotal(result.total);
      setError(null);
    } catch (err) {
      listRequest.onFailure(request, err, loadList);
      if (mounted.current && listRequest.isCurrent(request)) setError(normalizeError(err));
    } finally {
      if (mounted.current && listRequest.isCurrent(request)) setLoading(false);
    }
  }, [keyword, todo, openOnly, page, pageSize, sortDesc, createdPeriod?.from, createdPeriod?.to, listRequest, mounted, beginList, defaultsReady]);

  const summaryTodo = todo && todo !== "UNASSIGNED" ? "ALL" : todo;
  const loadSummary = useCallback(async () => {
    if (!mounted.current) return;
    const { token: request, signal } = summaryRequest.startRead();
    setSummaryError(null);
    const dates: Parameters<typeof leadsApi.summary>[0] = summaryTodo ? { todo: summaryTodo } : createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {};
    const params = { ...dates, ...(keyword.trim() ? { keyword: keyword.trim() } : {}) };
    const display = beginSummary(params);
    setSummaryLoading(!display.resume);
    try {
      const result = await leadsApi.summary(params, { signal });
      if (!result || !Number.isSafeInteger(result.total_count) || result.total_count < 0
          || !Number.isSafeInteger(result.open_count) || result.open_count < 0
          || result.open_count > result.total_count) {
        throw new Error("客户需求统计数据不完整，请重新加载");
      }
      if (mounted.current && summaryRequest.isCurrent(request)) {
        display.commit();
        setSummary(result);
      }
    } catch (err) {
      summaryRequest.onFailure(request, err, loadSummary);
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryError(normalizeError(err));
    } finally {
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryLoading(false);
    }
  }, [keyword, summaryTodo, createdPeriod?.from, createdPeriod?.to, summaryRequest, mounted, beginSummary]);

  const resetKey = JSON.stringify([createdPeriod?.from, createdPeriod?.to]);
  const load = useCustomerListRefresh({
    active, resetKey, page, setPage, loadList, loadSummary, listRequest, summaryRequest,
  });

  return {
    todo, setTodo, openOnly, setOpenOnly, rows, total, summary, loading: active && (loading || !defaultsReady), summaryLoading, error, summaryError,
    searchInput, setSearchInput, keyword, setKeyword, sortDesc, setSortDesc,
    page, setPage, pageSize, setPageSize, setError, load, loadList, loadSummary,
  };
}
