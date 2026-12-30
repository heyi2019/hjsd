import { useListResume } from "@/shared/reload/useListResume";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { isValidFacetCounts } from "@/shared/lib/lists/pageResponse";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { captureReadScope, normalizeError } from "@/shared/api/client";
import { ordersApi, type OrderListParams, type OrderLedgerSummary } from "@/shared/api/orders-api/orders";
import { useMountedRef } from "@/shared/hooks/useMountedRef";

type SummaryFilters = NonNullable<Parameters<typeof ordersApi.ledgerSummary>[0]>;

export function useLedgerSummary(queryFilters: SummaryFilters, ready: boolean, searchRevision: number) {
  const [ledgerSummary, setLedgerSummary] = useState<OrderLedgerSummary | null>(null);
  const [gameTypes, setGameTypes] = useState<string[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const request = useRecoverableQuery(ready);
  const mounted = useMountedRef();

  const needsSummary = useRef(true);
  const combinedRead = useRef<ReturnType<typeof ordersApi.listPage> | null>(null);
  const beginSummary = useListResume(ready);
  const prepared = useRef<{
    params: OrderListParams;
    current: () => boolean;
    page: ReturnType<typeof ordersApi.listPage>;
    summary: Promise<OrderLedgerSummary>;
  }>();
  const preparePage = (params: OrderListParams) => {
    if (prepared.current?.params === params && prepared.current.current()) return;
    const valid = captureReadScope();
    const expires = performance.now() + 1500;
    const page = ordersApi.listPage(params);
    const summary = ordersApi.ledgerSummary(queryFilters);
    prepared.current = { params, page, summary, current: () => valid() && performance.now() < expires };
    // 用户可能按下后移开。失败的预读不阻止再次正式请求。
    void Promise.all([page, summary]).catch(() => {
      if (prepared.current?.page === page) prepared.current = undefined;
    });
  };

  const loadSummary = useCallback(async (page?: ReturnType<typeof ordersApi.listPage>, preparedSummary?: Promise<OrderLedgerSummary>) => {
    if (!mounted.current) return;
    const { token: requestId, signal } = request.startRead();
    needsSummary.current = false;
    const display = beginSummary(queryFilters);
    setSummaryLoading(!display.resume);
    setSummaryError(null);
    try {
      const result = page ? (await page).summary : await (preparedSummary ?? ordersApi.ledgerSummary(queryFilters, signal));
      if (!mounted.current || !request.isCurrent(requestId)) return;
      if (!result || !Array.isArray(result.game_types) || !result.game_types.every((value) => typeof value === "string")
        || !isValidFacetCounts(result.type_total, result.type_counts)) {
        throw new Error("订单统计数据不完整，请重新加载");
      }
      display.commit();
      setLedgerSummary(result);
      setGameTypes(result.game_types);
      setSummaryError(null);
    } catch (error) {
      if (mounted.current && request.isCurrent(requestId)) {
        // 合并请求失败由列表负责重试，避免网络恢复时再次并发两次分润计算。
        if (page) needsSummary.current = true;
        else request.onFailure(requestId, error, loadSummary);
        setSummaryError(normalizeError(error));
      }
    } finally {
      if (mounted.current && request.isCurrent(requestId)) setSummaryLoading(false);
    }
  }, [queryFilters, request, mounted, beginSummary]);

  // 列表在同一轮布局中发起读取，先使旧筛选的统计失效。翻页和排序复用统计。
  useLayoutEffect(() => {
    needsSummary.current = true;
    combinedRead.current = null;
    if (!ready) setSummaryLoading(false);
    return request.invalidate;
  }, [ready, queryFilters, searchRevision, request]);

  const loadPage = useCallback((params: OrderListParams, refresh = false, signal?: AbortSignal) => {
    const readSummary = refresh || needsSummary.current || Boolean(combinedRead.current);
    const combined = readSummary && params.allocation_status;
    // 分页参数由 useMemo 持有。参数、权限或写入版本变化后不接手旧读取。
    const entry = prepared.current;
    prepared.current = undefined;
    const initial = !refresh && !combined && entry?.params === params && entry.current() ? entry : undefined;
    const page = initial?.page ?? ordersApi.listPage(combined ? { ...params, include_summary: true } : params, signal);
    if (combined) {
      combinedRead.current = page;
      const clear = () => { if (combinedRead.current === page) combinedRead.current = null; };
      void page.then(clear, clear);
    }
    if (readSummary) void loadSummary(combined ? page : undefined, initial?.summary);
    return page;
  }, [loadSummary]);

  return { ledgerSummary, gameTypes, summaryLoading, summaryError, loadSummary, loadPage, preparePage };
}
