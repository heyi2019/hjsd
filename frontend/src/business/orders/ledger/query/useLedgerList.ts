import { isAxiosError } from "axios";
import { useListResume } from "@/shared/reload/useListResume";
import { shouldDebounceKeyword, useBusinessSearch, useSearchSubmission } from "@/business/shared/businessSearch";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useActiveReload } from "@/shared/reload/useActiveReload";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import dayjs, { type Dayjs } from "dayjs";
import type { AllocationStatus, Order } from "@/shared/api/types/orders";
import { captureApiSession, normalizeError } from "@/shared/api/client";
import { ACCOUNT_STATUS_LABEL } from "@/shared/lib/labels";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { useSession } from "@/shared/state/session";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import type { BusinessFilterKey, BusinessModeFilterKey } from "@/business/orders/helpers";
import { useListFirstPaint } from "@/shared/reload/useListFirstPaint";
import { useLedgerScroll } from "./useLedgerScroll";
import { useLedgerExport } from "../exporting/useLedgerExport";
import { useLedgerSummary } from "../summary/useLedgerSummary";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { useMountedRef } from "@/shared/hooks/useMountedRef";

type Opt = { value: string; label: string };

export interface InitialLedgerFilters {
  status?: string;
  keyword?: string;
  tradeDateFrom?: string;
  tradeDateTo?: string;
}

/**
 * 订单台账列表：数据加载、筛选、分页、排序、导出与选项词典。
 */
export function useLedgerList(params: { active: boolean; initialMine: boolean; initialFilters?: InitialLedgerFilters; deferPage?: boolean; mobile?: boolean }) {
  const { active, initialMine, initialFilters, deferPage = false, mobile = false } = params;
  const { username } = useSession();
  const { gameLabel } = useGameReferences();
  const initialStatus = initialFilters?.status;
  const initialKeyword = initialFilters?.keyword;
  const initialTradeDateFrom = initialFilters?.tradeDateFrom;
  const initialTradeDateTo = initialFilters?.tradeDateTo;
  const [orders, setOrders] = useState<Order[]>([]);
  const [pageTotal, setPageTotal] = useState(0);
  const previousListQuery = useRef<{ keyword: string | undefined; filters: string; revision: number } | null>(null);
  const [loadError, setLoadError] = useState<{ message: string; code?: string } | null>(null);
  // 预挂载时尚无首批数据，首次激活直接显示加载态，避免先渲染空表又同步重绘。
  const [loading, setLoading] = useState(!deferPage);
  const [mineOrders, setMineOrders] = useState(initialMine);
  const requestSequence = useRecoverableQuery(active);
  const mounted = useMountedRef();
  const [page, setPage] = useState(1);
  // 已出库订单按出库时间排序，未出库订单在后按入库时间倒序。
  const { ready: defaultsReady, sortDesc: ledgerSortDesc, setSortDesc: setLedgerSortDesc, pageSize, setPageSize } = useListDefaults("LEDGER", 10, active);
  const [orderTypeFilter, setOrderTypeFilter] = useState<BusinessFilterKey>("all");
  const [orderStatusFilter, setOrderStatusFilter] = useState(initialStatus ?? "all");
  const [businessModeFilter, setBusinessModeFilter] = useState<BusinessModeFilterKey>("all");
  const [gameTypeFilter, setGameTypeFilter] = useState("all");
  const [allocationStatus, setAllocationStatus] = useState<AllocationStatus | "all">("all");
  const [inventoryStatusFilter, setInventoryStatusFilter] = useState("all");
  const [inventoryOperatorIds, setInventoryOperatorIds] = useState<number[]>([]);
  const [saleOperatorIds, setSaleOperatorIds] = useState<number[]>([]);
  const { activeEmployees, error: employeesError } = useEmployeeOptions(active && initialMine);
  const myOperator = active && initialMine && !employeesError
    ? activeEmployees.find((employee) => employee.username === username)
    : undefined;
  const myOperatorId = myOperator?.id;
  const [dateRange, setCompleteDateRange] = useState<[Dayjs, Dayjs] | null>(() => (
    initialTradeDateFrom && initialTradeDateTo
      ? [dayjs(initialTradeDateFrom), dayjs(initialTradeDateTo)]
      : null
  ));
  const [entryDates, setEntryDates] = useState({ from: initialTradeDateFrom, to: initialTradeDateTo });
  const setDateRange = (value: [Dayjs, Dayjs] | null) => {
    setEntryDates({ from: undefined, to: undefined });
    setCompleteDateRange(value);
  };
  const singleDateLabel = !dateRange && (entryDates.from ? `${entryDates.from} 起` : entryDates.to ? `截至 ${entryDates.to}` : "");
  // 业务类型、业务模式、责任方和关联关系均来自后端选项词典。
  const orderBusinessOptions: Opt[] = useOptionSet("ORDER_BUSINESS") ?? [];
  const orderBusinessModeOptions: Opt[] = useOptionSet("ORDER_BUSINESS_MODE") ?? [];
  const inventoryStatusOptions: Opt[] = [
    { value: "all", label: "全部库存状态" },
    ...(["WAITING", "SOLD", "VOID"] as const).map((value) => ({ value, label: ACCOUNT_STATUS_LABEL[value] })),
  ];
  const { keyword, setKeyword, shared } = useBusinessSearch(initialKeyword);
  const { searchRevision, submitSearch, pendingSearch } = useSearchSubmission();

  // mine 由服务端按登录身份判定。员工资料仅补全筛选框显示，不改变本次查询。
  const inventoryFilter = mineOrders ? undefined : inventoryOperatorIds;
  const saleFilter = mineOrders ? undefined : saleOperatorIds;
  const summaryFilters = useMemo(() => ({
    mine: mineOrders,
    ...(orderTypeFilter !== "all" ? { order_type: orderTypeFilter } : {}),
    ...(businessModeFilter !== "all" ? { business_mode: businessModeFilter } : {}),
    ...(gameTypeFilter !== "all" ? { game_type: gameTypeFilter } : {}),
    ...(allocationStatus !== "all" ? { allocation_status: allocationStatus } : {}),
    ...(inventoryStatusFilter !== "all" ? { account_status: inventoryStatusFilter } : {}),
    ...(inventoryFilter?.length ? { inventory_operator_ids: inventoryFilter } : {}),
    ...(saleFilter?.length ? { sale_operator_ids: saleFilter } : {}),
    ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
    ...(dateRange ? {
      trade_date_from: dateRange[0].format("YYYY-MM-DD"),
      trade_date_to: dateRange[1].format("YYYY-MM-DD"),
    } : { trade_date_from: entryDates.from, trade_date_to: entryDates.to }),
  }), [entryDates, mineOrders, orderTypeFilter, businessModeFilter, gameTypeFilter, allocationStatus, inventoryStatusFilter, inventoryFilter, saleFilter, keyword, dateRange]);
  const queryFilters = useMemo(() => ({
    ...summaryFilters,
    ...(orderStatusFilter !== "all" ? { status: orderStatusFilter } : {}),
  }), [summaryFilters, orderStatusFilter]);

  const { ledgerExporting, exportLedger, exportLedgerXlsx } = useLedgerExport(queryFilters, ledgerSortDesc);

  const initialQueryKey = JSON.stringify([initialMine, initialStatus, initialTradeDateFrom, initialTradeDateTo, initialKeyword]);
  const [initializedQueryKey, setInitializedQueryKey] = useState<string | null>(null);
  // 普通切回沿用当前筛选，只有外部指定条件时才等待筛选同步。
  const hasEntryFilters = Boolean(initialMine || initialStatus || initialKeyword !== undefined || initialTradeDateFrom || initialTradeDateTo);
  const queryReady = !hasEntryFilters || initializedQueryKey === initialQueryKey;
  const { ledgerSummary, gameTypes, summaryLoading, summaryError, loadSummary, loadPage, preparePage } = useLedgerSummary(
    summaryFilters, active && defaultsReady && queryReady, searchRevision,
  );
  const beginList = useListResume(active);
  const beginPaint = useListFirstPaint({ narrowPreloaded: !active });
  useLedgerScroll(active && queryReady && defaultsReady && !deferPage,
    JSON.stringify([queryFilters, page, pageSize, ledgerSortDesc, mobile]));
  // 仅保留当前身份、当前查询和页码的成功结果。分润写入会使普通 GET 缓存失效。
  const displayed = useRef<{ key: string; current: () => boolean; saved: boolean } | null>(null);
  const [allocationComplete, setAllocationComplete] = useState(false);
  const pageParams = useMemo(() => ({
    ...queryFilters, sort_desc: ledgerSortDesc, limit: pageSize, offset: (page - 1) * pageSize,
  }), [queryFilters, ledgerSortDesc, pageSize, page]);
  // 只在首次按下时启动已确定的普通查询。正式加载仍经过同一 GET 去重层和请求序号校验。
  const prepareFirstPage = () => {
    if (mobile || active || !defaultsReady || !queryReady || hasEntryFilters || page !== 1
      || allocationStatus !== "all" || keyword || ledgerSummary || orders.length || loadError || summaryError) return;
    preparePage(pageParams);
  };
  const loadList = useCallback(async (refresh = false) => {
    if (!mounted.current) return;
    const { token: requestId, signal } = requestSequence.startRead();
    pendingSearch.current = signal;
    const params = pageParams;
    const key = JSON.stringify(params);
    if (!mobile || displayed.current?.key !== key || !displayed.current.current()) {
      displayed.current = null;
      setAllocationComplete(false);
    }
    const display = beginList(params);
    setLoading(!display.resume);
    try {
      // 仅窄窗预挂台账首次激活时让出绘制机会。直达、触屏和后续查询立即消费结果。
      const paint = beginPaint(signal);
      const result = await loadPage(params, refresh, signal);
      if (paint) await paint;
      if (!mounted.current || !requestSequence.isCurrent(requestId)) return;
      assertPageResponse(result);
      const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > lastPage) {
        displayed.current = null;
        setOrders([]);
        setPageTotal(result.total);
        setLoadError(null);
        setPage(lastPage);
        return;
      }
      display.commit();
      const complete = params.allocation_status === "pending" && result.total === 0 && displayed.current?.saved === true;
      setAllocationComplete(complete);
      displayed.current = mobile ? { key, current: captureApiSession(), saved: complete } : null;
      setOrders(result.items);
      setPageTotal(result.total);
      setLoadError(null);
    } catch (error) {
      if (mounted.current && requestSequence.isCurrent(requestId)) {
        const failure = normalizeError(error);
        const status = isAxiosError(error) ? error.response?.status : undefined;
        const denied = status === 401 || status === 403 || ["AUTH_REQUIRED", "TOKEN_EXPIRED", "PERMISSION_DENIED"].includes(failure.code ?? "");
        if (denied || !displayed.current?.current()) {
          displayed.current = null;
          setAllocationComplete(false);
          setOrders([]);
          setPageTotal(0);
        }
        requestSequence.onFailure(requestId, error, loadList);
        setLoadError(failure);
      }
    } finally {
      if (pendingSearch.current === signal) pendingSearch.current = undefined;
      if (mounted.current && requestSequence.isCurrent(requestId)) setLoading(false);
    }
  }, [pageParams, page, pageSize, requestSequence, mounted, loadPage, beginList, beginPaint, mobile, pendingSearch]);

  useEffect(() => {
    if (active && hasEntryFilters) {
      setMineOrders(initialMine);
      if (!initialMine) {
        setInventoryOperatorIds([]);
        setSaleOperatorIds([]);
      }
      setOrderStatusFilter(initialStatus ?? "all");
      // 工作台和审计入口指定的条件同时用于列表与统计，避免叠加上次查询。
      if (!shared) setKeyword(initialKeyword ?? "");
      setOrderTypeFilter("all");
      setBusinessModeFilter("all");
      setGameTypeFilter("all");
      setInventoryStatusFilter("all");
      setAllocationStatus("all");
      setEntryDates({ from: initialTradeDateFrom, to: initialTradeDateTo });
      setCompleteDateRange((previous) => {
        if (previous?.[0].format("YYYY-MM-DD") === initialTradeDateFrom && previous?.[1].format("YYYY-MM-DD") === initialTradeDateTo) return previous;
        return initialTradeDateFrom && initialTradeDateTo ? [dayjs(initialTradeDateFrom), dayjs(initialTradeDateTo)] : null;
      });
      setPage(1);
      setInitializedQueryKey(initialQueryKey);
    } else setInitializedQueryKey(null);
  }, [active, hasEntryFilters, initialMine, initialStatus, initialTradeDateFrom, initialTradeDateTo, initialKeyword, initialQueryKey]);

  useEffect(() => {
    // 员工目录仅补全“我的订单”，退出该范围后保留手选负责人。
    if (!active || !initialMine || !mineOrders) return;
    const mineOperatorIds = myOperatorId !== undefined ? [myOperatorId] : [];
    setInventoryOperatorIds((previous) => previous.length === mineOperatorIds.length && previous.every((id, index) => id === mineOperatorIds[index]) ? previous : mineOperatorIds);
    setSaleOperatorIds((previous) => previous.length === mineOperatorIds.length && previous.every((id, index) => id === mineOperatorIds[index]) ? previous : mineOperatorIds);
  }, [active, initialQueryKey, initialMine, mineOrders, myOperatorId]);

  // 其他业务页签也能改共享搜索词，仅在条件未变时恢复原页。
  const lastActiveKeyword = useRef(queryFilters.keyword);
  // keep-alive 重新激活、筛选变更、翻页或排序变更时均由后端返回当前页。
  useLayoutEffect(() => {
    if (!active || deferPage || !defaultsReady || !queryReady) {
      previousListQuery.current = null;
      return requestSequence.invalidate;
    }
    const { keyword: searchKeyword, ...otherFilters } = queryFilters;
    if (lastActiveKeyword.current !== searchKeyword) {
      lastActiveKeyword.current = searchKeyword;
      if (page !== 1) {
        setPage(1);
        return requestSequence.invalidate;
      }
    }
    const filters = JSON.stringify(otherFilters);
    const previous = previousListQuery.current;
    const debounceSearch = previous !== null && previous.revision === searchRevision && previous.filters === filters
      && shouldDebounceKeyword(previous.keyword, searchKeyword);
    previousListQuery.current = { keyword: searchKeyword, filters, revision: searchRevision };
    if (debounceSearch) setLoading(true);
    const timer = debounceSearch ? window.setTimeout(() => void loadList(), 250) : undefined;
    if (!debounceSearch) void loadList();
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      requestSequence.invalidate();
    };
  }, [defaultsReady, active, deferPage, queryReady, initialQueryKey, page, loadList, queryFilters, requestSequence, searchRevision]);

  const gameTypeOptions = useMemo(
    () => [{ value: "all", label: "全部游戏类型" }, ...gameTypes.map((value) => ({ value, label: gameLabel(value) }))],
    [gameTypes, gameLabel],
  );

  // 写操作或手动重试同时刷新列表和统计；普通翻页只读取列表。
  const load = useCallback(async () => {
    if (queryFilters.allocation_status) await loadList(true);
    else await Promise.all([loadSummary(), loadList()]);
  }, [queryFilters, loadList, loadSummary]);
  const reloadCurrent = useActiveReload(load, active && queryReady);

  const reloadAfterAllocation = (orderId: number) => {
    if (allocationStatus === "pending" && displayed.current && orders.some(row => row.id === orderId)) {
      displayed.current.saved = true;
    }
    return reloadCurrent();
  };

  return {
    prepareFirstPage,
    allocationComplete,
    reloadAfterAllocation,
    orders,
    ledgerSummary,
    pageTotal,
    summaryLoading,
    summaryError,
    loadSummary,
    setOrders,
    loadError,
    loading,
    page,
    setPage,
    pageSize,
    setPageSize,
    ledgerSortDesc,
    setLedgerSortDesc,
    ledgerExporting,
    mineOrders,
    setMineOrders,
    exportLedger,
    exportLedgerXlsx,
    orderTypeFilter,
    setOrderTypeFilter,
    orderStatusFilter,
    setOrderStatusFilter,
    businessModeFilter,
    setBusinessModeFilter,
    gameTypeFilter,
    setGameTypeFilter,
    inventoryStatusFilter,
    setInventoryStatusFilter,
    inventoryOperatorIds,
    setInventoryOperatorIds,
    saleOperatorIds,
    setSaleOperatorIds,
    myOperator,
    dateRange,
    singleDateLabel,
    setDateRange,
    keyword,
    setKeyword,
    submitSearch,
    orderBusinessOptions,
    orderBusinessModeOptions,
    inventoryStatusOptions,
    allocationStatus,
    setAllocationStatus,
    gameTypeOptions,
    load: reloadCurrent,
  };
}
