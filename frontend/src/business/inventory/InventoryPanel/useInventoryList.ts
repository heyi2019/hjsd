import { type Dayjs } from "dayjs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { stocksApi } from "../../../shared/api/stocks.api";
import type { InventoryStats } from "../../../shared/api/types/accounts";
import { normalizeError } from "../../../shared/api/client";
import { useOptionSet } from "../../../shared/lib/optionSets";
import { mergeInventoryAccount, type InventoryOrderRow } from "./types";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";
import { useMountedRef } from "../../../shared/hooks/useMountedRef";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";
import { useInventoryExport } from "./useInventoryExport";
import { assertPageResponse, isValidFacetCounts } from "../../../shared/lib/pageResponse";

export function useInventoryList({ active = true, refreshKey = 0, initialAgeGtDays, initialKeyword }: { active?: boolean; refreshKey?: number; initialAgeGtDays?: number; initialKeyword?: string }) {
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
  const [keyword, setKeyword] = useState(initialKeyword ?? "");
  const [searchRevision, setSearchRevision] = useState(0);
  const submitSearch = () => setSearchRevision((value) => value + 1);
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [sortDesc, setSortDesc] = useState(true);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [serverGameTypes, setServerGameTypes] = useState<string[]>([]);
  const locallyRemovedIdsRef = useRef(new Set<number>());
  const removalOriginsRef = useRef(new Map<number, string>());
  const loadSequence = useLatestRequest();
  const mounted = useMountedRef();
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
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;
  const markLocallyRemoved = (id: number) => {
    locallyRemovedIdsRef.current.add(id);
    removalOriginsRef.current.set(id, queryKeyRef.current);
    setInventoryStats(null);
  };

  const load = useCallback(async () => {
    const requestId = loadSequence.start();
    setListLoading(true);
    try {
      const params = { ...filters, limit: pageSize, offset: (page - 1) * pageSize };
      const data = locallyRemovedIdsRef.current.size
        ? await stocksApi.inventoryLedger(params, { fresh: true })
        : await stocksApi.inventoryLedger(params);
      if (!loadSequence.isCurrent(requestId)) return;
      assertPageResponse(data, "库存列表数据不完整，请重新加载");
      if (!isValidFacetCounts(data.facet_total, data.type_counts)
        || !Array.isArray(data.game_types) || !data.game_types.every((value) => typeof value === "string")) {
        throw new Error("库存列表数据不完整，请重新加载");
      }
      const list = data.items
        .filter(({ account }) => !locallyRemovedIdsRef.current.has(account.id))
        .map(({ account, order }) => mergeInventoryAccount(order, account));
      const freshIds = new Set(data.items.map(({ account }) => account.id));
      removalOriginsRef.current.forEach((origin, id) => {
        if (origin === queryKey && !freshIds.has(id)) {
          locallyRemovedIdsRef.current.delete(id);
          removalOriginsRef.current.delete(id);
        }
      });
      if (data.items.some(({ account }) => locallyRemovedIdsRef.current.has(account.id))) {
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
        setRows(list);
      }
    } catch (err) {
      if (loadSequence.isCurrent(requestId)) {
        setRows([]);
        setTotalCount(0);
        setInventoryStats(null);
        setListError(true);
        setError(normalizeError(err));
      }
    } finally {
      if (loadSequence.isCurrent(requestId)) setListLoading(false);
    }
  }, [filters, page, pageSize, loadSequence, queryKey]);
  const currentLoadRef = useRef(load);
  currentLoadRef.current = load;
  const activeRef = useRef(active);
  useLayoutEffect(() => { activeRef.current = active; }, [active]);
  const reloadCurrent = useCallback(() => mounted.current && activeRef.current ? currentLoadRef.current() : Promise.resolve(), [mounted]);

  const wasActiveRef = useRef(false);
  const previousInitialAgeRef = useRef(initialAgeGtDays);
  const previousInitialKeywordRef = useRef(initialKeyword);
  const previousSearchRef = useRef<{ keyword: string | undefined; filters: string; refreshKey: number; revision: number } | null>(null);
  useEffect(() => {
    if (!active) {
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
    const clearForEntry = (initialAgeGtDays !== undefined || initialKeyword !== undefined) && otherFilterCount > 0;
    if (reset && (clearForEntry || page !== 1 || ageGtDays !== initialAgeGtDays || keyword !== (initialKeyword ?? ""))) {
      if (clearForEntry) clearOtherFilters();
      setAgeGtDays(initialAgeGtDays);
      setKeyword(initialKeyword ?? "");
      setPage(1);
      return loadSequence.invalidate;
    }
    const { keyword: searchKeyword, ...otherFilters } = filters;
    const filterKey = JSON.stringify(otherFilters);
    const previous = previousSearchRef.current;
    const debounceSearch = previous !== null && previous.revision === searchRevision && previous.filters === filterKey
      && previous.refreshKey === refreshKey && previous.keyword !== searchKeyword;
    previousSearchRef.current = { keyword: searchKeyword, filters: filterKey, refreshKey, revision: searchRevision };
    const timer = debounceSearch ? window.setTimeout(() => void load(), 250) : undefined;
    if (debounceSearch) setListLoading(true);
    if (!debounceSearch) void load();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      loadSequence.invalidate();
    };
  }, [active, ageGtDays, clearOtherFilters, filters, initialAgeGtDays, initialKeyword, load, loadSequence, otherFilterCount, page, refreshKey, searchRevision]);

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
    countInventoryRows, totalCount, setTotalCount,
    handleExport, exporting, markLocallyRemoved,
  };
}
