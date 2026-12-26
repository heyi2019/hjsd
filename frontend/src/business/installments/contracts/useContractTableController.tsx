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
  const {
    payTarget, deliverTarget, recoverTarget, cancelTarget, settleTarget, defaultTarget, waiveTarget, extendTarget,
    setPayTarget, setDeliverTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget, setWaiveTarget, setExtendTarget,
    payForm, deliverForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm, write,
  } = modal;
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [listError, setListError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [totalsLoading, setTotalsLoading] = useState(true);
  const [totalsError, setTotalsError] = useState<{ message: string; code?: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  // 筛选条件/reloadKey 变化会重新触发 load；用请求序号丢弃过期响应，避免旧请求
  // 后到覆盖新筛选的列表与合计（与 useLedgerList 同一范式）。
  const listSeqRef = useRecoverableQuery(active);
  const totalsSeqRef = useRecoverableQuery(active);
  const mounted = useMountedRef();
  const rangeParams = useMemo(() => ({
    contract_type: contractType,
    status: status || undefined,
    keyword: keyword || undefined,
    inst_no: instNo || undefined,
    trade_date_from: dateFrom || undefined,
    trade_date_to: dateTo || undefined,
  }), [contractType, status, keyword, instNo, dateFrom, dateTo]);
  const loadList = useCallback(async () => {
    if (!mounted.current) return;
    const seq = listSeqRef.start();
    setLoading(true);
    await installmentsApi.page({ ...rangeParams, limit: pageSize, offset: (page - 1) * pageSize, sort_desc: sortDesc })
        .then((result) => {
          if (!listSeqRef.isCurrent(seq)) return;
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
        })
        .catch((err) => {
          if (!listSeqRef.isCurrent(seq)) return;
          listSeqRef.onFailure(seq, err, loadList);
          setRows([]);
          setPageTotal(0);
          setListError(true);
          setError(normalizeError(err));
        })
        .finally(() => { if (listSeqRef.isCurrent(seq)) setLoading(false); });
  }, [rangeParams, page, pageSize, sortDesc, mounted]);

  const loadTotals = useCallback(async () => {
    if (!mounted.current) return;
    const seq = totalsSeqRef.start();
    setTotalsLoading(true);
    setTotalsError(null);
    await installmentsApi.totals(rangeParams)
      .then((summary) => {
        if (!summary || !isMoneyString(summary.total_receivable) || !isMoneyString(summary.total_paid)
            || !isMoneyString(summary.total_remaining) || !Number.isSafeInteger(summary.total_count)
            || summary.total_count < 0 || !Number.isSafeInteger(summary.overdue_count)
            || summary.overdue_count < 0 || summary.overdue_count > summary.total_count) {
          throw new Error("分期合计数据不完整，请重新加载");
        }
        if (totalsSeqRef.isCurrent(seq)) setTotals(summary);
      })
      .catch((err) => {
        if (!totalsSeqRef.isCurrent(seq)) return;
        totalsSeqRef.onFailure(seq, err, loadTotals);
        setTotalsError(normalizeError(err));
      })
      .finally(() => { if (totalsSeqRef.isCurrent(seq)) setTotalsLoading(false); });
  }, [rangeParams, mounted]);

  const load = useCallback(async () => {
    await Promise.all([loadList(), loadTotals()]);
  }, [loadList, loadTotals]);
  const latestLoadRef = useRef({ active, load });
  latestLoadRef.current = { active, load };
  const reloadAfterAction = useCallback(async () => {
    const current = latestLoadRef.current;
    if (current.active) await current.load();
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
    return () => { listSeqRef.invalidate(); };
  }, [active, loadList, page, reloadKey, resetKey]);
  useEffect(() => {
    if (!active) return;
    void loadTotals();
    return () => { totalsSeqRef.invalidate(); };
  }, [active, loadTotals, reloadKey]);

  const {
    recoveryReceipt, setRecoveryReceipt, exportCsv, submitPay, submitDeliver, openDeliver, submitRecover,
    submitCancel, submitSettleEarly, submitDefault, submitWaive,
    submitExtend, updateOperationOperators, isOperatorUpdating, operatorError,
  } = useContractActions({
    modal, rows,
    load: reloadAfterAction, setExporting,
    filters: { ...rangeParams, sort_desc: sortDesc },
  });

  // 总应收 / 剩余应收都只采用后端下发值（含「不小于 0」的 clamp），前端不再自行推导。
  const totalReceivable = totals?.total_receivable ?? null;
  const totalPaid = totals?.total_paid ?? null;
  const overdueCount = totals?.overdue_count ?? null;

  const { arrange: arrangeColumns } = useListViewColumns("INSTALLMENT");
  // 所有依赖均为稳定引用：gameLabel(useCallback) / forms(FormInstance) / setXxxTarget(useState setter)
  // / refundPostingPermission(字符串值) / openDeliver(已 useCallback)。故列数组只在依赖真正变化时重建，
  // 搜索键入、翻页、loading 变化不再重复构造两个大列数组。
  const { columns: rawColumns, scheduleColumns, contractActions } = useMemo(() => buildContractColumns({
    gameLabel,
    payForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm,
    setPayTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget,
    setWaiveTarget, setExtendTarget, openDeliver, refundPostingPermission, canCancel,
  }), [gameLabel, payForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm,
    setPayTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget,
    setWaiveTarget, setExtendTarget, openDeliver, refundPostingPermission, canCancel]);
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
    payTarget,
    setPayTarget,
    deliverTarget,
    setDeliverTarget,
    recoverTarget,
    setRecoverTarget,
    cancelTarget,
    setCancelTarget,
    settleTarget,
    setSettleTarget,
    defaultTarget,
    setDefaultTarget,
    waiveTarget,
    setWaiveTarget,
    extendTarget,
    setExtendTarget,
    error,
    listError,
    setError,
    loading,
    totalsLoading,
    totalsError,
    setLoading,
    write,
    payForm,
    deliverForm,
    recoverForm,
    cancelForm,
    settleForm,
    defaultForm,
    waiveForm,
    extendForm,
    load,
    exporting,
    setExporting,
    recoveryReceipt, setRecoveryReceipt, exportCsv,
    submitPay,
    submitDeliver,
    openDeliver,
    submitRecover,
    submitCancel,
    submitSettleEarly,
    submitDefault,
    submitWaive,
    submitExtend,
    updateOperationOperators,
    isOperatorUpdating,
    operatorError,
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
