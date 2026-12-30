import { useListResume } from "@/shared/reload/useListResume";
import { useDeviceDay } from "@/shared/hooks/useDayPeriod";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readContractPage, readContractTotals } from "../installmentEntry";
import type { Installment, InstallmentTotals } from "../../../shared/api/types/installments";
import { captureReadScope, normalizeError } from "../../../shared/api/client";
import { useMountedRef } from "../../../shared/hooks/useMountedRef";
import { isMoneyString } from "../../../shared/lib/money";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";

/** 列表与合计分别持有请求序号，断线后只补读失败的一项。 */
function useContractQuery(active: boolean, initiallyLoading = false) {
  const query = useRecoverableQuery(active);
  const mounted = useMountedRef();
  const [loading, setLoading] = useState(initiallyLoading);
  const run = useCallback(async function read<T>(
    fetch: () => Promise<T>, accept: (value: T) => void, reject: (error: unknown) => void,
    start?: () => void, resume = false,
  ): Promise<void> {
    if (!mounted.current || !active) return;
    const token = query.start();
    setLoading(!resume);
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

export type ContractDataParams = { contractType?: string; reloadKey: number; active?: boolean; dateRange?: [string, string] | null; status?: string; keyword?: string; instNo?: string };

export function useContractData(params: ContractDataParams) {
  const { contractType, reloadKey, active = true, dateRange, status, keyword, instNo } = params;
  // 跨日重查到期窗口及合计，保留用户当前的筛选、排序和页码。
  const day = useDeviceDay(active);
  // 上层每次渲染都会新建 [from, to] 数组，直接当 useCallback 依赖会每次变化 →
  // load 变 → useEffect 触发 → 无限重拉。这里只依赖两个原始字符串。
  const dateFrom = dateRange?.[0] ?? "";
  const dateTo = dateRange?.[1] ?? "";
  const [rows, setRows] = useState<Installment[]>([]);
  const [totals, setTotals] = useState<InstallmentTotals | null>(null);
  const { ready, sortDesc, setSortDesc, pageSize, setPageSize } = useListDefaults("INSTALLMENT");
  const [page, setPage] = useState(1);
  const [pageTotal, setPageTotal] = useState(0);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [listError, setListError] = useState(false);
  const { run: readList, loading, setLoading, invalidate: invalidateList } = useContractQuery(active, true);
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
  const beginDisplay = useListResume(active);
  const pageQuery = useCallback((next: number, size: number) => ({
    ...rangeParams, limit: size, offset: (next - 1) * size, sort_desc: sortDesc,
  }), [rangeParams, sortDesc]);
  // 点击时就发起列表读取。只向同一天、同版本、同权限的目标页交接一次，合计不跟随翻页。
  const pendingPage = useRef<{
    key: string; current: () => boolean; result: ReturnType<typeof readContractPage>;
  } | null>(null);
  useEffect(() => () => { pendingPage.current = null; }, [active]);
  const onPageChange = useCallback((next: number, size: number) => {
    if (!active || !ready || (next === page && size === pageSize)) return;
    const request = pageQuery(next, size);
    const key = JSON.stringify({ request, day, reloadKey });
    const current = captureReadScope();
    const result = readContractPage(request);
    void result.catch(() => undefined);
    pendingPage.current = { key, current, result };
    setLoading(true);
    setPage(next);
    setPageSize(size);
  }, [active, ready, page, pageSize, pageQuery, day, reloadKey, setLoading, setPageSize]);
  const loadList = useCallback(() => {
    const request = pageQuery(page, pageSize);
    // 同日、同一刷新版本的近期结果可在返回时保留，仍重新核对合约。
    const display = beginDisplay({ request, day, reloadKey });
    return readList(
      () => {
        const pending = pendingPage.current;
        pendingPage.current = null;
        return pending?.current() && pending.key === JSON.stringify({ request, day, reloadKey })
          ? pending.result : readContractPage(request);
      },
      result => {
        assertPageResponse(result, "分期列表数据不完整，请重新加载");
        const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
        if (page > lastPage) {
          setPage(lastPage);
          return;
        }
        display.commit();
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
      undefined, display.resume,
    );
  }, [beginDisplay, day, reloadKey, readList, pageQuery, page, pageSize]);

  const beginTotals = useListResume(active);
  const loadTotals = useCallback(() => {
    const display = beginTotals({ rangeParams, day, reloadKey });
    return readTotals(
      () => readContractTotals(rangeParams),
      summary => {
        if (!summary || !isMoneyString(summary.total_receivable) || !isMoneyString(summary.total_paid)
            || !isMoneyString(summary.total_remaining) || !Number.isSafeInteger(summary.total_count)
            || summary.total_count < 0 || !Number.isSafeInteger(summary.overdue_count)
            || summary.overdue_count < 0 || summary.overdue_count > summary.total_count) {
          throw new Error("分期合计数据不完整，请重新加载");
        }
        display.commit();
        setTotals(summary);
      },
      error => setTotalsError(normalizeError(error)),
      () => setTotalsError(null), display.resume,
    );
  }, [beginTotals, day, reloadKey, readTotals, rangeParams]);

  const load = useCallback(async () => {
    await Promise.all([loadList(), loadTotals()]);
  }, [loadList, loadTotals]);
  const latestLoadRef = useRef({ active, load, loadList, status, keyword, totalsError });
  latestLoadRef.current = { active, load, loadList, status, keyword, totalsError };
  const reloadAfterAction = useCallback(async (change: "operators" | "deliver" | "balance" = "balance") => {
    const current = latestLoadRef.current;
    if (!current.active) return;
    // 已结清转为已交付不改变金额或逾期数，但最新筛选可能改变合约归属。
    const listOnly = change === "operators" ||
      (change === "deliver" && !current.status && !current.keyword && !current.totalsError);
    await (listOnly ? current.loadList() : current.load());
  }, []);

  const resetKey = JSON.stringify([rangeParams, sortDesc]);
  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    if (!active || !ready) return;
    if (previousResetKey.current !== resetKey) {
      previousResetKey.current = resetKey;
      if (page !== 1) {
        setPage(1);
        return;
      }
    }
    void loadList();
    return invalidateList;
  }, [active, ready, day, invalidateList, loadList, page, reloadKey, resetKey]);
  useEffect(() => {
    if (!active) return;
    void loadTotals();
    return invalidateTotals;
  }, [active, day, invalidateTotals, loadTotals, reloadKey]);

  // 总应收 / 剩余应收都只采用后端下发值（含「不小于 0」的 clamp），前端不再自行推导。
  const totalReceivable = totals?.total_receivable ?? null;
  const totalPaid = totals?.total_paid ?? null;
  const overdueCount = totals?.overdue_count ?? null;

  return {
    rangeParams, reloadAfterAction,
    rows, setRows, sortDesc, setSortDesc, page, setPage, pageSize, onPageChange, pageTotal,
    error, listError, setError, loading, totalsLoading, totalsError, setLoading,
    load, loadList, loadTotals, totalReceivable, totalPaid,
    totalRemaining: totals?.total_remaining ?? null,
    totalCount: totals?.total_count ?? null,
    overdueCount,
    reminders: totals?.reminders,
  };
}
