import { useListDefaults } from "@/shared/lib/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { installmentsApi } from "../../../shared/api/installments.api";
import type { Installment, InstallmentTotals } from "../../../shared/api/types/installments";
import { normalizeError } from "../../../shared/api/client";
import { useEmployeeOptions } from "../../../shared/hooks/useEmployeeOptions";
import { useMountedRef } from "../../../shared/hooks/useMountedRef";
import { useListViewColumns } from "../../../shared/lib/listColumns";
import { isMoneyString } from "../../../shared/lib/money";
import { assertPageResponse } from "../../../shared/lib/pageResponse";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../../shared/state/session";
import type { Permission } from "../../../shared/state/session";
import { useContractActions } from "./useContractActions";
import { useContractModalState } from "./useContractModalState";
import { buildContractColumns } from "./contractColumns";
import { useGameReferences } from "../../../shared/hooks/useGameReferences";

/** 列表与合计分别持有请求序号，断线后只补读失败的一项。 */
function useContractQuery(active: boolean, initiallyLoading = false) {
  const query = useRecoverableQuery(active);
  const mounted = useMountedRef();
  const [loading, setLoading] = useState(initiallyLoading);
  const run = useCallback(async function read<T>(
    fetch: () => Promise<T>, accept: (value: T) => void, reject: (error: unknown) => void,
    start?: () => void,
  ): Promise<void> {
    if (!mounted.current || !active) return;
    const token = query.start();
    setLoading(true);
    start?.();
    try {
      const result = await fetch();
      if (query.isCurrent(token)) accept(result);
    } catch (error) {
      if (!query.isCurrent(token)) return;
      query.onFailure(token, error, () => void read(fetch, accept, reject, start));
      reject(error);
    } finally {
      if (query.isCurrent(token)) setLoading(false);
    }
  }, [active, mounted, query]);
  return { run, loading, setLoading, invalidate: query.invalidate };
}

export function useContractTableController(params: { contractType?: string; reloadKey: number; active?: boolean; dateRange?: [string, string] | null; status?: string; keyword?: string; instNo?: string }) {
  const { contractType, reloadKey, active = true, dateRange, status, keyword, instNo } = params;
  // 上层每次渲染都会新建 [from, to] 数组，直接当 useCallback 依赖会每次变化 →
  // load 变 → useEffect 触发 → 无限重拉。这里只依赖两个原始字符串。
  const dateFrom = dateRange?.[0] ?? "";
  const dateTo = dateRange?.[1] ?? "";
  const [rows, setRows] = useState<Installment[]>([]);
  const [totals, setTotals] = useState<InstallmentTotals | null>(null);
  const { sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("INSTALLMENT");
  const [page, setPage] = useState(1);
  const [pageTotal, setPageTotal] = useState(0);
  const { can } = useSession();
  const canEditOperators = can("order.update") && can("installment.read");
  const { employees: allEmployees, activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(
    canEditOperators || ["order.create", "report.read", "order.event.post", "finance.order.event.post", "installment.pay", "installment.settle", "installment.recover", "installment.default", "installment.waive", "installment.extend"].some(code => can(code)),
  );
  const { gameLabel } = useGameReferences();
  // 终止分期退款：后端接受 order.event.post 或 finance.order.event.post 任一，取当前用户实际持有的码做门控。
  const canCancel = can("installment.cancel");
  const refundPostingPermission: Permission = can("order.event.post") ? "order.event.post" : "finance.order.event.post";
  const modal = useContractModalState(active);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [listError, setListError] = useState(false);
  const { run: readList, loading, setLoading, invalidate: invalidateList } = useContractQuery(active);
  const { run: readTotals, loading: totalsLoading, invalidate: invalidateTotals } = useContractQuery(active, true);
  const [totalsError, setTotalsError] = useState<{ message: string; code?: string } | null>(null);
  const rangeParams = useMemo(() => ({
    contract_type: contractType,
    status: status || undefined,
    keyword: keyword || undefined,
    inst_no: instNo || undefined,
    trade_date_from: dateFrom || undefined,
    trade_date_to: dateTo || undefined,
  }), [contractType, status, keyword, instNo, dateFrom, dateTo]);
  const loadList = useCallback(() => readList(
    () => installmentsApi.page({ ...rangeParams, limit: pageSize, offset: (page - 1) * pageSize, sort_desc: sortDesc }),
    result => {
      assertPageResponse(result, "分期列表数据不完整，请重新加载");
      const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setRows(result.items);
      setPageTotal(result.total);
      setListError(false);
      setError(null);
    },
    error => {
      setRows([]);
      setPageTotal(0);
      setListError(true);
      setError(normalizeError(error));
    },
  ), [readList, rangeParams, page, pageSize, sortDesc]);

  const loadTotals = useCallback(() => readTotals(
    () => installmentsApi.totals(rangeParams),
    summary => {
      if (!summary || !isMoneyString(summary.total_receivable) || !isMoneyString(summary.total_paid)
          || !isMoneyString(summary.total_remaining) || !Number.isSafeInteger(summary.total_count)
          || summary.total_count < 0 || !Number.isSafeInteger(summary.overdue_count)
          || summary.overdue_count < 0 || summary.overdue_count > summary.total_count) {
        throw new Error("分期合计数据不完整，请重新加载");
      }
      setTotals(summary);
    },
    error => setTotalsError(normalizeError(error)),
    () => setTotalsError(null),
  ), [readTotals, rangeParams]);

  const load = useCallback(async () => {
    await Promise.all([loadList(), loadTotals()]);
  }, [loadList, loadTotals]);
  const latestLoadRef = useRef({ active, load, loadList });
  latestLoadRef.current = { active, load, loadList };
  const reloadAfterAction = useCallback(async (listOnly = false) => {
    const current = latestLoadRef.current;
    if (current.active) await (listOnly ? current.loadList() : current.load());
  }, []);

  const resetKey = JSON.stringify([rangeParams, sortDesc]);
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
    return invalidateList;
  }, [active, invalidateList, loadList, page, reloadKey, resetKey]);
  useEffect(() => {
    if (!active) return;
    void loadTotals();
    return invalidateTotals;
  }, [active, invalidateTotals, loadTotals, reloadKey]);

  const actions = useContractActions({
    modal, rows,
    load: reloadAfterAction, reloadOperators: () => reloadAfterAction(true),
    filters: { ...rangeParams, sort_desc: sortDesc },
  });

  // 总应收 / 剩余应收都只采用后端下发值（含「不小于 0」的 clamp），前端不再自行推导。
  const totalReceivable = totals?.total_receivable ?? null;
  const totalPaid = totals?.total_paid ?? null;
  const overdueCount = totals?.overdue_count ?? null;

  const { arrange: arrangeColumns } = useListViewColumns("INSTALLMENT");
  const { columns: rawColumns, scheduleColumns, contractActions } = useMemo(() => buildContractColumns({
    gameLabel, open: modal.open, refundPostingPermission, canCancel,
  }), [gameLabel, modal.open, refundPostingPermission, canCancel]);
  // 列编排收敛到 controller 一次完成（arrange 引用由共享模块稳定），Panel 直接用 columns。
  const mobile = useH5Viewport();
  const showActions = mobile || can("order.event.post") || (canCancel && can(refundPostingPermission)) || ["installment.pay", "installment.settle", "installment.default", "installment.recover"].some(code => can(code));
  const columns = useMemo(() => arrangeColumns(
    showActions ? rawColumns : rawColumns.filter(column => column.key !== "actions"),
  ), [arrangeColumns, rawColumns, showActions]);

  return {
    rows,
    setRows,
    sortDesc,
    setSortDesc,
    page,
    setPage,
    pageSize,
    setPageSize,
    pageTotal,
    can,
    refundPostingPermission,
    modal,
    error,
    listError,
    setError,
    loading,
    totalsLoading,
    totalsError,
    setLoading,
    load,
    loadList,
    loadTotals,
    ...actions,
    totalReceivable,
    totalPaid,
    totalRemaining: totals?.total_remaining ?? null,
    totalCount: totals?.total_count ?? null,
    overdueCount,
    reminders: totals?.reminders,
    allEmployees,
    canEditOperators,
    employees,
    employeeError: employeeError ? normalizeError(employeeError) : null,
    employeesSettled,
    employeesLoading,
    reloadEmployees,
    columns,
    scheduleColumns,
    contractActions,
  };
}

export type ContractTableController = ReturnType<typeof useContractTableController>;
