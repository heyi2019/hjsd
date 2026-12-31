import { CustomerListReadiness } from "./customerListReadiness";
import { useListFirstPaint } from "@/shared/reload/useListFirstPaint";
import { useListResume } from "@/shared/reload/useListResume";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useCustomerListRefresh } from "../shared/list/useCustomerListRefresh";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { customersApi, freshCustomerPage } from "../../shared/api/customers.api";
import { captureApiSession, captureReadScope, normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import type { Customer, CustomerSummary } from "../../shared/api/types/customers";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { today } from "../../shared/lib/format";
import { appMessage } from "../../shared/ui/appFeedback";

export function useCustomerList({ active = true, orderFilter, createdPeriod }: {
  active?: boolean;
  orderFilter?: { from?: string; to?: string };
  createdPeriod?: { from: string; to: string } | null;
}) {
  const [rows, setRows] = useState<Customer[] | null>(null);
  const [summary, setSummary] = useState<CustomerSummary | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  // 保活行和缓存可先展示，但只在本次有效读取提交后放行后台任务。
  const notifyReady = useContext(CustomerListReadiness);
  const [listReady, setListReady] = useState(false);
  const [summaryReady, setSummaryReady] = useState(false);
  useEffect(() => {
    if (!active) {
      setListReady(false);
      setSummaryReady(false);
    }
  }, [active]);
  useEffect(() => {
    if (!active || !listReady || !summaryReady || !notifyReady) return;
    notifyReady(true);
    return () => notifyReady(false);
  }, [active, listReady, summaryReady, notifyReady]);
  // 列配置就绪到首个请求启动之间保持加载态，避免短暂渲染空列表。
  const [loading, setLoading] = useState(true);
  const { ready: defaultsReady, sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("CUSTOMER");
  const [page, setPage] = useState(1);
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

  const summaryFilters = useMemo(() => ({
    ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
    ...(statusFilter ? { status: statusFilter } : {}),
    ...(creatorFilter.length > 0 ? { created_by: creatorFilter } : {}),
    ...(orderFilter ? { mine_orders: true, trade_date_from: orderFilter.from, trade_date_to: orderFilter.to } : {}),
  }), [creatorFilter, keyword, statusFilter, Boolean(orderFilter), orderFilter?.from, orderFilter?.to]);
  const filters = useMemo(() => ({
    ...summaryFilters,
    ...(createdPeriod ? { created_from: createdPeriod.from, created_to: createdPeriod.to } : {}),
  }), [summaryFilters, createdPeriod?.from, createdPeriod?.to]);

  // 同一筛选翻页保留数量，切换期次时不沿用上一期的结果。
  const [pageCount, setPageCount] = useState<{ filters: typeof filters; total: number } | null>(null);
  // GET 预读或返回命中时，直接绘制目标页。正式读取仍负责确认、错误和失效处理。
  const cached = active && defaultsReady && !error && (loading || rows === null)
    && Object.keys(filters).length === 0
    ? freshCustomerPage(pageSize, (page - 1) * pageSize, sortDesc) : undefined;
  const total = cached?.total ?? pageCount?.total ?? 0;
  const periodCount = createdPeriod && pageCount?.filters === filters ? total : null;

  const exportCustomers = async () => {
    if (!mounted.current) return;
    const isCurrent = captureApiSession();
    await exportAction.run(async () => {
      try {
        const file = await customersApi.exportCsv({ ...filters, sort_desc: sortDesc });
        if (!mounted.current || !isCurrent()) return;
        if (!file?.size) throw new Error("导出文件为空，请重试");
        downloadBlob(file, `客户-${today()}.csv`);
        appMessage.success("客户数据已导出");
      } catch (err) {
        if (mounted.current && isCurrent()) appMessage.error(normalizeError(err).message);
      }
    });
  };

  const beginPaint = useListFirstPaint({ narrowPreloaded: !active });
  const beginList = useListResume(active);
  const beginSummary = useListResume(active);
  const pageParams = useCallback((next: number, size: number) => ({
    ...filters,
    limit: size,
    offset: (next - 1) * size,
    ...(sortDesc ? {} : { sort_desc: false }),
  }), [filters, sortDesc]);
  const pendingPage = useRef<{
    key: string; valid: () => boolean; controller: AbortController; request: ReturnType<typeof customersApi.page>;
  } | null>(null);
  useEffect(() => () => {
    pendingPage.current?.controller.abort();
    pendingPage.current = null;
  }, [active]);
  function onPageChange(next: number, size: number) {
    if (next === page && size === pageSize) return;
    if (active && defaultsReady) {
      // 点击即发起，交给下一次同参数、同权限的列表读取一次性消费。
      pendingPage.current?.controller.abort();
      const controller = new AbortController();
      const params = pageParams(next, size);
      const request = customersApi.page(params, { signal: controller.signal });
      pendingPage.current = { key: JSON.stringify(params), valid: captureReadScope(), controller, request };
      void request.catch(() => undefined);
      setLoading(true);
    }
    setPage(next);
    setPageSize(size);
  }
  const loadList = useCallback(async () => {
    if (!defaultsReady || !mounted.current) return;
    setListReady(false);
    const { token: request, signal } = listRequest.startRead();
    const params = pageParams(page, pageSize);
    const display = beginList(params);
    setLoading(!display.resume);
    const paint = beginPaint(signal);
    const pending = pendingPage.current;
    pendingPage.current = null;
    const reuse = pending && pending.key === JSON.stringify(params) && pending.valid();
    if (reuse) signal.addEventListener("abort", () => pending.controller.abort(), { once: true });
    else pending?.controller.abort();
    const response = reuse ? pending.request : customersApi.page(params, { signal });
    await response.then(async (customerPage) => {
      if (paint) await paint;
      if (!mounted.current || !listRequest.isCurrent(request)) return;
      assertPageResponse(customerPage);
      if (!customerPage.items.length && page > 1 && (page - 1) * pageSize >= customerPage.total) {
        setPage(Math.max(1, Math.ceil(customerPage.total / pageSize)));
        return;
      }
      display.commit();
      setRows(customerPage.items);
      setListReady(true);
      setPageCount({ filters, total: customerPage.total });
      setError(null);
    }).catch((err) => {
      if (mounted.current && listRequest.isCurrent(request)) {
        listRequest.onFailure(request, err, loadList);
        setError(normalizeError(err));
      }
    }).finally(() => {
      if (mounted.current && listRequest.isCurrent(request)) setLoading(false);
    });
  }, [filters, page, pageSize, pageParams, listRequest, mounted, beginList, beginPaint, defaultsReady]);

  const loadSummary = useCallback(async () => {
    if (!mounted.current) return;
    setSummaryReady(false);
    const { token: request, signal } = summaryRequest.startRead();
    setSummaryError(null);
    const params = { today_date: today(), ...summaryFilters };
    const display = beginSummary(params);
    setSummaryLoading(!display.resume);
    await customersApi.summary(params, { signal }).then((customerSummary) => {
      if (!mounted.current || !summaryRequest.isCurrent(request)) return;
      if (!customerSummary || !Number.isSafeInteger(customerSummary.total_count)
          || customerSummary.total_count < customerSummary.month_count
          || !Number.isSafeInteger(customerSummary.month_count) || customerSummary.month_count < 0
          || !Number.isSafeInteger(customerSummary.today_count) || customerSummary.today_count < 0
          || customerSummary.today_count > customerSummary.month_count) {
        throw new Error("客户统计数据不完整，请重新加载");
      }
      display.commit();
      setSummary(customerSummary);
      setSummaryReady(true);
    }).catch((err) => {
      if (mounted.current && summaryRequest.isCurrent(request)) {
        summaryRequest.onFailure(request, err, loadSummary);
        setSummaryError(normalizeError(err));
      }
    }).finally(() => {
      if (mounted.current && summaryRequest.isCurrent(request)) setSummaryLoading(false);
    });
  }, [summaryFilters, summaryRequest, mounted, beginSummary]);

  const resetKey = JSON.stringify([Boolean(orderFilter), orderFilter?.from, orderFilter?.to, createdPeriod?.from, createdPeriod?.to]);
  const load = useCustomerListRefresh({
    active, resetKey, page, setPage, loadList, loadSummary, listRequest, summaryRequest,
  });

  return {
    rows: cached?.items ?? rows, total, periodCount, summary, summaryLoading, summaryError, error,
    loading: active && !cached && (loading || !defaultsReady),
    sortDesc, setSortDesc, page, setPage, pageSize, onPageChange,
    searchInput, setSearchInput, keyword, setKeyword, statusFilter, setStatusFilter,
    creatorFilter, setCreatorFilter, exporting: exportAction.pending, exportCustomers, load, loadSummary,
  };
}
