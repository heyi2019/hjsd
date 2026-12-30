import { useListFirstPaint } from "@/shared/reload/useListFirstPaint";
import { useInventoryScroll } from "./useInventoryScroll";
import { shouldDebounceKeyword, useBusinessSearch, useSearchSubmission } from "@/business/shared/businessSearch";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useActiveReload } from "@/shared/reload/useActiveReload";
import { type Dayjs } from "dayjs";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { stocksApi } from "@/shared/api/stocks.api";
import type { InventoryStats } from "@/shared/api/types/accounts";
import { captureReadScope, normalizeError } from "@/shared/api/client";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { mergeInventoryAccount, type InventoryOrderRow } from "../types";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useInventoryExport } from "./useInventoryExport";
import { assertPageResponse, isValidFacetCounts } from "@/shared/lib/lists/pageResponse";

export function useInventoryList({ active = true, refreshKey = 0, initialAgeGtDays, initialKeyword }: { active?: boolean; refreshKey?: number; initialAgeGtDays?: number; initialKeyword?: string }) {
  const beginPaint = useListFirstPaint();
  const [rows, setRows] = useState<InventoryOrderRow[]>([]);
  const [inventoryStats, setInventoryStats] = useState<InventoryStats | null>(null);
  const [typeCounts, setTypeCounts] = useState<Record<string, number>>({});
  const [totalCount, setTotalCount] = useState(0);
  const [facetTotal, setFacetTotal] = useState(0);
  const [businessMode, setBusinessMode] = useState<string | undefined>();
  const [inventoryType, setInventoryType] = useState<string | undefined>();
  const [gameTypeFilter, setGameTypeFilter] = useState<string | undefined>();
  const [inventoryOperatorIds, setInventoryOperatorIds] = useState<number[]>([]);
  const [ageGtDays, setAgeGtDays] = useState<number | undefined>(initialAgeGtDays);
  const [nonzeroTransitCost, setNonzeroTransitCost] = useState(false);
  const { keyword, setKeyword, shared } = useBusinessSearch(initialKeyword);
  const { searchRevision, submitSearch, pendingSearch } = useSearchSubmission();
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const { ready: defaultsReady, sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("INVENTORY");
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  // 预挂载时尚无首批数据，首次激活直接显示加载态，避免先渲染空表又同步重绘。
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [page, setPage] = useState(1);
  const [serverGameTypes, setServerGameTypes] = useState<string[]>([]);
  const removalOriginsRef = useRef(new Map<number, { query: string; current: () => boolean }>());
  const loadSequence = useRecoverableQuery(active);
  const businessOptions = useOptionSet("INVENTORY_BUSINESS");
  const inventoryTypeOptions = useOptionSet("INVENTORY_TYPE");
  const { gameLabel } = useGameReferences();
  const gameTypeOptions = useMemo(() => serverGameTypes.map((value) => ({ value, label: gameLabel(value) })), [serverGameTypes, gameLabel]);
  const otherFilterCount = [dateRange, gameTypeFilter, inventoryOperatorIds.length, inventoryType, businessMode, nonzeroTransitCost].filter(Boolean).length;
  const activeFilterCount = otherFilterCount + Number(Boolean(ageGtDays));

  const clearOtherFilters = useCallback(() => {
    setDateRange(null);
    setGameTypeFilter(undefined);
    setInventoryOperatorIds([]);
    setNonzeroTransitCost(false);
    setInventoryType(undefined);
    setBusinessMode(undefined);
  }, []);

  function clearQuery() {
    clearOtherFilters();
    setAgeGtDays(undefined);
    setKeyword("");
    setPage(1);
    submitSearch();
  }

  const filters = useMemo(() => ({
    business_mode: businessMode,
    inventory_type: inventoryType,
    game_type: gameTypeFilter,
    ...(inventoryOperatorIds.length ? { inventory_operator_ids: inventoryOperatorIds } : {}),
    ...(ageGtDays ? { age_gt_days: ageGtDays } : {}),
    ...(nonzeroTransitCost ? { nonzero_transit_cost: true } : {}),
    keyword: keyword.trim() || undefined,
    date_from: dateRange?.[0].format("YYYY-MM-DD"),
    date_to: dateRange?.[1].format("YYYY-MM-DD"),
    sort_desc: sortDesc,
  }), [businessMode, inventoryType, gameTypeFilter, inventoryOperatorIds, ageGtDays, nonzeroTransitCost, keyword, dateRange, sortDesc]);

  const { handleExport, exporting } = useInventoryExport(filters);

  const queryKey = JSON.stringify([filters, page, pageSize]);
  useInventoryScroll(active, queryKey, initialAgeGtDays, initialKeyword);
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;
  const markLocallyRemoved = (id: number) => {
    removalOriginsRef.current.set(id, { query: queryKeyRef.current, current: captureReadScope() });
    setInventoryStats(null);
  };

  // 只在返回同一已成功查询的库存页时保留列表，仍绕过缓存核对库存。
  const displayedQuery = useRef<string | null>(null);
  const load = useCallback(async (returning = false) => {
    const { token: requestId, signal } = loadSequence.startRead();
    pendingSearch.current = signal;
    setListLoading(!returning || displayedQuery.current !== queryKey);
    displayedQuery.current = null;
    try {
      const params = { ...filters, limit: pageSize, offset: (page - 1) * pageSize };
      // 售出后若切页中断了空列表核对，后续退款回库仍会返回同一账号。
      // 只对请求发起前已经失效的移除标记采信强刷结果，不能用写入前的响应解除保护。
      const removed = removalOriginsRef.current;
      const expired = [...removed].filter(([, origin]) => !origin.current());
      const firstPaint = beginPaint(signal);
      const data = await stocksApi.inventoryLedger(params, { signal, ...(returning || removalOriginsRef.current.size ? { fresh: true } : {}) });
      if (firstPaint) await firstPaint;
      if (!loadSequence.isCurrent(requestId)) return;
      assertPageResponse(data, "库存列表数据不完整，请重新加载");
      if (!isValidFacetCounts(data.facet_total, data.type_counts)
        || !Array.isArray(data.game_types) || !data.game_types.every((value) => typeof value === "string")) {
        throw new Error("库存列表数据不完整，请重新加载");
      }
      expired.forEach(([id, origin]) => {
        if (removed.get(id) === origin) removed.delete(id);
      });
      // 只有等待服务端确认的移除项需要核对，避免每次翻页都建立整页 ID 集合。
      const pending = new Set<number>();
      const list: InventoryOrderRow[] = [];
      for (const { account, order } of data.items) {
        if (removed.has(account.id)) pending.add(account.id);
        else list.push(mergeInventoryAccount(order, account));
      }
      removed.forEach((origin, id) => {
        if (origin.query === queryKey && !pending.has(id)) removed.delete(id);
      });
      if (pending.size) {
        setRows(list);
        setTotalCount(0);
        setInventoryStats(null);
        setListError(true);
        setError({ message: "库存数据尚未同步，请重新加载" });
        return;
      }
      setTotalCount(data.total);
      setFacetTotal(data.facet_total);
      setTypeCounts(data.type_counts);
      setServerGameTypes(data.game_types);
      setInventoryStats(data.stats);
      setListError(false);
      setError(null);
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (page > lastPage) {
        setRows([]);
        setPage(lastPage);
      } else {
        displayedQuery.current = queryKey;
        setRows(list);
      }
    } catch (err) {
      if (loadSequence.isCurrent(requestId)) {
        setRows([]);
        setTotalCount(0);
        setInventoryStats(null);
        setListError(true);
        loadSequence.onFailure(requestId, err, load);
        setError(normalizeError(err));
      }
    } finally {
      if (pendingSearch.current === signal) pendingSearch.current = undefined;
      if (loadSequence.isCurrent(requestId)) setListLoading(false);
    }
  }, [beginPaint, filters, page, pageSize, loadSequence, queryKey, pendingSearch]);
  const reloadCurrent = useActiveReload(load, active);

  const wasActiveRef = useRef(false);
  const resumePending = useRef(false);
  const previousInitialAgeRef = useRef(initialAgeGtDays);
  const previousInitialKeywordRef = useRef(initialKeyword);
  const lastActiveKeyword = useRef(filters.keyword);
  const previousSearchRef = useRef<{ keyword: string | undefined; filters: string; refreshKey: number; revision: number } | null>(null);
  // 筛选已提交时立即取消上一页请求，在浏览器绘制前发出新查询。
  useLayoutEffect(() => {
    if (!active) {
      if (wasActiveRef.current) resumePending.current = true;
      wasActiveRef.current = false;
      previousSearchRef.current = null;
      return loadSequence.invalidate;
    }
    // keep-alive 下审计「处理」列可能二次跳到库存并带新的账号编号关键词，
    // initialKeyword 变化须与 ageGtDays 同等对待：重置筛选+分页后重新加载。
    const reset = !wasActiveRef.current || previousInitialAgeRef.current !== initialAgeGtDays
      || previousInitialKeywordRef.current !== initialKeyword;
    wasActiveRef.current = true;
    previousInitialAgeRef.current = initialAgeGtDays;
    previousInitialKeywordRef.current = initialKeyword;
    const hasEntryFilters = initialAgeGtDays !== undefined || initialKeyword !== undefined;
    const needsReset = otherFilterCount > 0 || page !== 1 || ageGtDays !== initialAgeGtDays || (!shared && keyword !== (initialKeyword ?? ""));
    if (reset && hasEntryFilters && needsReset) {
      if (otherFilterCount > 0) clearOtherFilters();
      setAgeGtDays(initialAgeGtDays);
      if (!shared) setKeyword(initialKeyword ?? "");
      setPage(1);
      return loadSequence.invalidate;
    }
    // 列配置只延迟查询。进入页面时立即消费导航参数，避免配置返回后清空用户已输入的账号。
    if (!defaultsReady) return;
    const { keyword: searchKeyword, ...otherFilters } = filters;
    // 导航更新共享搜索词时不会触发库存输入框的翻页重置。
    if (lastActiveKeyword.current !== searchKeyword) {
      lastActiveKeyword.current = searchKeyword;
      if (page !== 1) {
        setPage(1);
        return loadSequence.invalidate;
      }
    }
    const filterKey = JSON.stringify(otherFilters);
    const previous = previousSearchRef.current;
    const debounceSearch = previous !== null && previous.revision === searchRevision && previous.filters === filterKey
      && previous.refreshKey === refreshKey && shouldDebounceKeyword(previous.keyword, searchKeyword);
    previousSearchRef.current = { keyword: searchKeyword, filters: filterKey, refreshKey, revision: searchRevision };
    const timer = debounceSearch ? window.setTimeout(() => void load(), 250) : undefined;
    if (debounceSearch) setListLoading(true);
    if (!debounceSearch) {
      void load(resumePending.current);
      resumePending.current = false;
    }
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      loadSequence.invalidate();
    };
  }, [defaultsReady, active, ageGtDays, clearOtherFilters, filters, initialAgeGtDays, initialKeyword, load, loadSequence, otherFilterCount, page, refreshKey, searchRevision]);

  const countInventoryRows = useCallback((type?: string) => {
    if (type) return typeCounts[type] ?? 0;
    return facetTotal;
  }, [facetTotal, typeCounts]);

  return {
    rows, setRows, inventoryStats, businessMode, setBusinessMode,
    inventoryType, setInventoryType, gameTypeFilter, setGameTypeFilter,
    inventoryOperatorIds, setInventoryOperatorIds,
    ageGtDays, setAgeGtDays,
    nonzeroTransitCost, setNonzeroTransitCost,
    keyword, setKeyword, submitSearch, activeFilterCount, clearQuery, dateRange, setDateRange, sortDesc, setSortDesc,
    page, setPage, pageSize, setPageSize, error, setError, listLoading, listError,
    businessOptions, inventoryTypeOptions, gameTypeOptions, load: reloadCurrent,
    countInventoryRows, totalCount,
    handleExport, exporting, markLocallyRemoved,
  };
}
