import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { customersApi } from "../../shared/api/customers.api";
import { normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import type { Customer } from "../../shared/api/types/customers";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "../../shared/lib/pageResponse";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { today } from "../../shared/lib/format";
import { appMessage } from "../../shared/ui/appFeedback";

export function useCustomerList({ active = true, orderFilter, createdPeriod }: {
  active?: boolean;
  orderFilter?: { from?: string; to?: string };
  createdPeriod?: { from: string; to: string } | null;
}) {
  const [rows, setRows] = useState<Customer[] | null>(null);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<{ month_count: number; today_count: number } | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [sortDesc, setSortDesc] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState<string | undefined>();
  const [creatorFilter, setCreatorFilter] = useState<string[]>([]);
  const exportAction = useAsyncAction();
  const listRequest = useRecoverableQuery(active);
  const summaryRequest = useRecoverableQuery(active);
  const mounted = useMountedRef();

  // 工作台按本人订单进入时，在列表和汇总发出首个请求前清掉上次的档案筛选。
  const orderEntry = orderFilter ? JSON.stringify([orderFilter.from, orderFilter.to]) : null;
  const [previousEntry, setPreviousEntry] = useState(orderEntry);
  if (previousEntry !== orderEntry) {
    setPreviousEntry(orderEntry);
    if (orderEntry !== null) {
      setSearchInput("");
      setKeyword("");
      setStatusFilter(undefined);
      setCreatorFilter([]);
      setPage(1);
    }
  }

  const filters = useMemo(() => ({
    ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(creatorFilter.length > 0 ? { created_by: creatorFilter } : {}),
    ...(orderFilter ? { mine_orders: true, trade_date_from: orderFilter.from, trade_date_to: orderFilter.to } : {}),
    ...(createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {}),
  }), [creatorFilter, keyword, statusFilter, Boolean(orderFilter), orderFilter?.from, orderFilter?.to, createdPeriod?.from, createdPeriod?.to]);

  const exportCustomers = async () => {
    await exportAction.run(async () => {
      try {
        downloadBlob(
          await customersApi.exportCsv({ ...filters, sort_desc: sortDesc }),
          `客户-${today()}.csv`,
        );
        appMessage.success("客户数据已导出");
      } catch (err) {
        appMessage.error(normalizeError(err).message);
      }
    });
  };

  const loadList = useCallback(async () => {
    if (!mounted.current) return;
    const request = listRequest.start();
    setLoading(true);
    const params = {
      ...filters,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      ...(sortDesc ? {} : { sort_desc: false }),
    };
    await customersApi.page(params).then((customerPage) => {
      if (!mounted.current || !listRequest.isCurrent(request)) return;
      assertPageResponse(customerPage);
      if (!customerPage.items.length && page > 1 && (page - 1) * pageSize >= customerPage.total) {
        setPage(Math.max(1, Math.ceil(customerPage.total / pageSize)));
        return;
      }
      setRows(customerPage.items);
      setTotal(customerPage.total);
      setError(null);
    }).catch((err) => {
      if (mounted.current && listRequest.isCurrent(request)) {
        listRequest.onFailure(request, err, loadList);
        setError(normalizeError(err));
      }
    }).finally(() => {
      if (mounted.current && listRequest.isCurrent(request)) setLoading(false);
    });
  }, [filters, page, pageSize, sortDesc, listRequest, mounted]);

  const loadSummary = useCallback(async () => {
    if (!mounted.current) return;
    const request = summaryRequest.start();
    setSummaryLoading(true);
    setSummaryError(null);
    const params = { today_date: today(), ...filters };
    await customersApi.summary(params).then((customerSummary) => {
      if (!mounted.current || !summaryRequest.isCurrent(request)) return;
      if (!customerSummary || !Number.isSafeInteger(customerSummary.month_count) || customerSummary.month_count < 0
          || !Number.isSafeInteger(customerSummary.today_count) || customerSummary.today_count < 0
          || customerSummary.today_count > customerSummary.month_count) {
        throw new Error("客户统计数据不完整，请重新加载");
      }
      setSummary(customerSummary);
    }).catch((err) => {
      if (mounted.current && summaryRequest.isCurrent(request)) {
        summaryRequest.onFailure(request, err, loadSummary);
        setSummaryError(normalizeError(err));
      }
    }).finally(() => {
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryLoading(false);
    });
  }, [filters, summaryRequest, mounted]);

  const latestLoad = useRef<() => Promise<void>>(async () => {});
  latestLoad.current = async () => {
    if (active) await Promise.all([loadList(), loadSummary()]);
  };
  // 写操作完成时刷新当前筛选，而不是操作开始时的旧闭包。
  const load = useCallback(() => latestLoad.current(), []);

  const resetKey = JSON.stringify([Boolean(orderFilter), orderFilter?.from, orderFilter?.to, createdPeriod?.from, createdPeriod?.to]);
  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    if (!active) return;
    if (previousResetKey.current !== resetKey) {
      previousResetKey.current = resetKey;
      if (page !== 1) {
        setPage(1);
        return;
      }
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
    rows, total, summary, summaryLoading, summaryError, error, loading,
    sortDesc, setSortDesc, page, setPage, pageSize, setPageSize,
    searchInput, setSearchInput, keyword, setKeyword, statusFilter, setStatusFilter,
    creatorFilter, setCreatorFilter, exporting: exportAction.pending, exportCustomers, load, loadSummary,
  };
}
