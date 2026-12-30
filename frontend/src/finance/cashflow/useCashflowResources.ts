import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";
import { type MutableRefObject, startTransition, useCallback, useEffect, useRef, useState } from "react";
import { appMessage } from "../../shared/ui/appFeedback";
import { cashflowsApi } from "../../shared/api/cashflows.api";
import type { Cashflow } from "../../shared/api/types/finance";
import { captureApiSession, normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { today } from "../../shared/lib/format";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS } from "../../shared/lib/labels";
import { isDecimalString } from "../../shared/lib/money";
import type { PeriodState } from "../../shared/state/businessPeriod";

/** 收支方向固定两项（Direction 枚举），不依赖词典。 */
const FLOW_DIRECTION_OPTIONS = [
  { value: "IN", label: "收入" },
  { value: "OUT", label: "支出" },
];

export type OverviewDetail = { kind: "account"; pool: number; direction?: "IN" | "OUT"; asOf: string } | { kind: "outflow" | "inflow"; start: string; asOf: string } | { kind: "deposits"; pool?: number; asOf: string } | { kind: "pending"; asOf: string };

export type CashflowDrilldown = Extract<OverviewDetail, { kind: "account" | "inflow" | "outflow" }>;
export type PendingCashflows = MutableRefObject<{
  key: string;
  currentSession: () => boolean;
  cancel: () => void;
  response: ReturnType<typeof cashflowsApi.list>;
} | null>;

function detailFilters(detail?: OverviewDetail) {
  return {
    occurred_from: detail && "start" in detail ? detail.start : undefined,
    occurred_to: detail?.asOf,
    pool_id: detail?.kind === "account" ? detail.pool : undefined,
    balance_flows: detail ? true : undefined,
    exclude_transfers: (detail && "start" in detail) || undefined,
    direction: detail?.kind === "account" ? detail.direction : detail?.kind === "inflow" ? "IN" : detail?.kind === "outflow" ? "OUT" : undefined,
  };
}

/** 资金流水查询域：筛选、服务端汇总、导出和列表状态集中在这里。 */
export function useCashflowResources(active: boolean, periodState: PeriodState, initialKeyword?: string, detail?: OverviewDetail, pending?: PendingCashflows) {
  const { ready: defaultsReady, sortDesc: cashflowSortDesc, setSortDesc: setCashflowSortDesc, pageSize: defaultPageSize } = useListDefaults("CASHFLOW", 10, active);
  const [cashflows, setCashflows] = useState<Cashflow[]>([]);
  const [cashflowTotal, setCashflowTotal] = useState(0);
  const [cashflowTotals, setCashflowTotals] = useState<{
    income: string; expense: string; incomeCount?: number; expenseCount?: number;
  }>({ income: "0.00", expense: "0.00" });
  const [settled, setSettled] = useState<{ key: string; currentSession: () => boolean }>();
  const [cashflowLoading, setCashflowLoading] = useState(active);
  const [cashflowError, setCashflowError] = useState<{ message: string; code?: string } | null>(null);
  const [cashflowKeyword, setCashflowKeyword] = useState(initialKeyword ?? "");
  const [searchRevision, setSearchRevision] = useState(0);
  const submitCashflowSearch = () => setSearchRevision((value) => value + 1);
  const [cashflowPoolId, setCashflowPoolId] = useState<number | undefined>();
  const [cashflowDirection, setCashflowDirection] = useState<string | undefined>();
  const [cashflowLedgerType, setCashflowLedgerType] = useState("");
  const [proofException, setProofException] = useState(false);
  const [cashflowAttribute, setCashflowAttribute] = useState("");
  const [cashflowCategory, setCashflowCategory] = useState("");
  // 审计定位历史流水时只放宽本页日期，不改变工作室等页面共用的业务周期。
  const [lookupAllPeriods, setLookupAllPeriods] = useState(Boolean(initialKeyword));
  const [appliedKeyword, setAppliedKeyword] = useState(initialKeyword);
  const cashflowPeriodState: PeriodState = lookupAllPeriods && initialKeyword ? {
    ...periodState,
    period: null,
    setPeriod: value => { setLookupAllPeriods(false); periodState.setPeriod(value); },
    useCurrentPeriod: () => { setLookupAllPeriods(false); periodState.useCurrentPeriod(); },
    usePreviousPeriod: () => { setLookupAllPeriods(false); periodState.usePreviousPeriod(); },
    useAllPeriods: () => { setLookupAllPeriods(false); periodState.useAllPeriods(); },
  } : periodState;
  const cashflowFrom = detail ? ("start" in detail ? detail.start : "") : cashflowPeriodState.period?.from ?? "";
  const cashflowTo = detail?.asOf ?? cashflowPeriodState.period?.to ?? "";
  const exportAction = useAsyncAction();
  const filterKey = JSON.stringify([cashflowFrom, cashflowTo, cashflowPoolId, cashflowDirection, cashflowLedgerType, cashflowAttribute, proofException, cashflowCategory, cashflowKeyword, cashflowSortDesc]);
  const { page: cashflowPage, pageSize: pagingSize, onPageChange: changePage, setPaging } = useFilterPagination(filterKey, defaultPageSize);
  // 分页状态在 effect 中跟随后台配置。用户手选之前直接用本次配置，避免先按 10 条发请求。
  const manualPaging = useRef(false);
  const cashflowPageSize = manualPaging.current ? pagingSize : defaultPageSize;
  useEffect(() => {
    if (appliedKeyword === initialKeyword) return;
    setAppliedKeyword(initialKeyword);
    if (!initialKeyword) {
      // 只清除审计带入的编号，不覆盖用户在查账后手动改写的搜索词。
      setCashflowKeyword(current => current === appliedKeyword ? "" : current);
      return;
    }
    setLookupAllPeriods(true);
    setCashflowKeyword(initialKeyword);
    setCashflowPoolId(undefined);
    setCashflowDirection(undefined);
    setCashflowLedgerType("");
    setCashflowAttribute("");
    setProofException(false);
    setCashflowCategory("");
    setPaging(current => current.page === 1 ? current : { ...current, page: 1 });
  }, [initialKeyword, appliedKeyword, setPaging]);
  const pagingRef = useRef({ filterKey, page: cashflowPage, pageSize: cashflowPageSize });
  pagingRef.current = { filterKey, page: cashflowPage, pageSize: cashflowPageSize };
  const mobile = useH5Viewport();
  const scope = detailFilters(detail);
  const filters = {
    ...scope,
    occurred_from: cashflowFrom || undefined,
    occurred_to: cashflowTo || undefined,
    pool_id: scope.pool_id ?? cashflowPoolId,
    direction: scope.direction ?? (cashflowDirection || undefined),
    ledger_type: cashflowLedgerType || undefined,
    proof_exception: proofException || undefined,
    accounting_attribute: cashflowAttribute || undefined,
    category: cashflowCategory.trim() || undefined,
    keyword: cashflowKeyword.trim() || undefined,
  };
  // 请求键按参数序列化，预取与明细页必须以同一顺序拼接列表选项。
  const listOptions = {
    sort_desc: cashflowSortDesc, include_proof_issues: true, include_proof_files: mobile ? undefined : true,
  };
  // 普通页签保留当前筛选和页码，总览下钻按目标的首屏查询。
  const pageParams = {
    ...filters, ...listOptions,
    limit: cashflowPageSize, offset: (cashflowPage - 1) * cashflowPageSize,
  };
  // 同一会话、同一页的空结果也已加载完成。换条件或下钻时不能沿用旧汇总。
  const cashflowsReady = Boolean(periodState.ready && appliedKeyword === initialKeyword
    && settled?.key === JSON.stringify(pageParams) && settled.currentSession());
  const pageParamsRef = useRef(pageParams);
  pageParamsRef.current = pageParams;
  function prepareCashflows(target?: CashflowDrilldown) {
    if (!pending || !defaultsReady || !periodState.ready || appliedKeyword !== initialKeyword) return;
    const params = target ? {
      ...detailFilters(target), ...listOptions,
      limit: defaultPageSize, offset: 0,
    } : pageParams;
    preparePage(params);
    // 桌面与路由切换同批更新，避免先重绘旧总览并清空待接手的请求。
    if (!target) {
      if (mobile) setCashflowLoading(true);
      else startTransition(() => setCashflowLoading(true));
    }
  }
  function preparePage(params: Parameters<typeof cashflowsApi.list>[0]) {
    if (!pending) return;
    const currentSession = captureApiSession();
    pending.current?.cancel();
    const controller = new AbortController();
    const response = cashflowsApi.list(params, controller.signal);
    void response.catch(() => undefined);
    pending.current = { key: JSON.stringify(params), currentSession, response, cancel: () => controller.abort() };
  }
  function setCashflowPage(next: number, size: number) {
    // 在卸载旧行之前启动请求，由下次渲染按会话和完整参数接手。
    const page = size === cashflowPageSize ? next : 1;
    if (active && cashflowsReady && (size !== cashflowPageSize || page !== cashflowPage)) {
      preparePage({ ...pageParams, limit: size, offset: (page - 1) * size });
    }
    manualPaging.current = true;
    changePage(page, size);
  }
  const cashflowListRequestRef = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const fetchCashflows = useCallback(async () => {
    if (!mounted.current) return;
    setCashflowLoading(true);
    setCashflowError(null);
    const { token: listRequestId, signal } = cashflowListRequestRef.startRead();
    const requestedPage = pagingRef.current;
    try {
      const params = pageParamsRef.current;
      const currentSession = captureApiSession();
      const first = pending?.current;
      if (pending) pending.current = null;
      // 接手总览发出的请求后，切换条件和退出明细也要能停止传输。
      const reuse = first?.currentSession() && first.key === JSON.stringify(params) ? first : null;
      if (!reuse) first?.cancel();
      if (reuse) signal.addEventListener("abort", reuse.cancel, { once: true });
      const result = await (reuse
        ? reuse.response.finally(() => signal.removeEventListener("abort", reuse.cancel))
        : cashflowsApi.list(params, signal));
      if (!mounted.current || !cashflowListRequestRef.isCurrent(listRequestId)) return;
      assertPageResponse(result, "资金流水数据不完整，请重新加载");
      if (!isDecimalString(result.total_in) || !isDecimalString(result.total_out)) {
        throw new Error("资金流水汇总数据不完整，请重新加载");
      }
      const lastPage = Math.max(1, Math.ceil(result.total / requestedPage.pageSize));
      if (requestedPage.page > lastPage) {
        setPaging({ ...requestedPage, page: lastPage });
        return;
      }
      setCashflows(result.items);
      setCashflowTotal(result.total);
      setCashflowTotals({
        income: result.total_in,
        expense: result.total_out,
        incomeCount: result.count_in,
        expenseCount: result.count_out,
      });
      setSettled({ key: JSON.stringify(params), currentSession });
    } catch (err) {
      if (mounted.current && cashflowListRequestRef.isCurrent(listRequestId)) {
        cashflowListRequestRef.onFailure(listRequestId, err, fetchCashflows);
        setSettled(undefined);
        setCashflowError(normalizeError(err));
      }
    } finally {
      if (mounted.current && cashflowListRequestRef.isCurrent(listRequestId)) setCashflowLoading(false);
    }
  }, [mounted, pending]);

  const lastFilterRef = useRef<{ base: string; keyword: string; revision: number } | null>(null);
  useEffect(() => {
    if (!active || !defaultsReady || appliedKeyword !== initialKeyword) {
      lastFilterRef.current = null;
      return;
    }
    const base = JSON.stringify([cashflowFrom, cashflowTo, cashflowPoolId, cashflowDirection, cashflowLedgerType, cashflowAttribute, proofException, cashflowCategory]);
    const previous = lastFilterRef.current;
    const keywordOnly = Boolean(cashflowKeyword.trim()) && previous !== null && previous.revision === searchRevision && previous.base === base && previous.keyword !== cashflowKeyword;
    lastFilterRef.current = { base, keyword: cashflowKeyword, revision: searchRevision };
    // 仅连续输入搜索词需要防抖。进入页面、翻页和显式搜索直接发起查询。
    if (!keywordOnly) {
      void fetchCashflows();
      return () => cashflowListRequestRef.invalidate();
    }
    cashflowListRequestRef.invalidate();
    setCashflowLoading(true);
    setCashflowError(null);
    // 完整订单号可直接定位，普通逐字输入继续防抖。
    if (/^(?:HS|TH|DG)\d{4}$/i.test(cashflowKeyword.trim())) {
      void fetchCashflows();
      return () => cashflowListRequestRef.invalidate();
    }
    const timer = window.setTimeout(() => void fetchCashflows(), 180);
    return () => {
      window.clearTimeout(timer);
      cashflowListRequestRef.invalidate();
    };
  }, [
    active,
    defaultsReady,
    appliedKeyword,
    initialKeyword,
    proofException,
    cashflowAttribute,
    cashflowCategory,
    cashflowDirection,
    cashflowFrom,
    cashflowLedgerType,
    cashflowKeyword,
    cashflowPoolId,
    cashflowTo,
    cashflowPage,
    cashflowPageSize,
    cashflowSortDesc,
    searchRevision,
    fetchCashflows,
  ]);

  const exportCashflows = async () => {
    if (!mounted.current) return;
    const isCurrent = captureApiSession();
    await exportAction.run(async () => {
      try {
        const file = await cashflowsApi.exportCsv({ ...filters, sort_desc: cashflowSortDesc });
        if (!mounted.current || !isCurrent()) return;
        if (!file?.size) throw new Error("导出文件为空，请重试");
        downloadBlob(file, `资金流水-${today()}.csv`);
      } catch (err) {
        if (mounted.current && isCurrent()) appMessage.error(normalizeError(err).message);
      }
    });
  };

  return {
    prepareCashflows,
    fixedDirection: scope.direction,
    cashflowPeriodState,
    cashflowSortDesc, setCashflowSortDesc,
    cashflows,
    cashflowTotal,
    cashflowPage,
    cashflowPageSize,
    setCashflowPage,
    cashflowTotals,
    cashflowsReady,
    cashflowLoading,
    cashflowError,
    cashflowKeyword,
    setCashflowKeyword,
    submitCashflowSearch,
    cashflowPoolId,
    setCashflowPoolId,
    cashflowDirection,
    setCashflowDirection,
    cashflowLedgerType,
    setCashflowLedgerType,
    proofException,
    cashflowAttribute,
    setProofException,
    setCashflowAttribute,
    cashflowCategory,
    setCashflowCategory,
    // 筛选选项用代码事实源（与后端枚举/新建流水表单同源），不用孤儿词典：
    // FUND_FLOW_ACCOUNTING_ATTRIBUTE 词典后端无种子代码，数据漂移（2026-11-18
    // 口径改版后与枚举差异更大），改走 ACCOUNTING_ATTRIBUTE_LABEL（与枚举一一对应）。
    flowDirectionOptions: FLOW_DIRECTION_OPTIONS,
    flowAttributeOptions: ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS,
    fetchCashflows,
    exportCashflows,
    cashflowExporting: exportAction.pending,
  };
}
