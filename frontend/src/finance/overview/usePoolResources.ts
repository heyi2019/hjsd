import { peekOverview, readOverview } from "./overviewEntry";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { poolsApi } from "../../shared/api/pools.api";
import type { FinanceOverview, Pool, PoolBalance } from "../../shared/api/types/finance";
import { isDecimalString } from "../../shared/lib/money";

function validOverview(result: FinanceOverview | undefined): result is FinanceOverview {
  const period = result?.period;
  if (!result || !Array.isArray(result.items) || !period
    || ![period.start, period.end, period.as_of].every(day => /^\d{4}-\d{2}-\d{2}$/.test(day))
    || period.start > period.as_of || period.as_of > period.end
    || !Number.isSafeInteger(result.open_count) || result.open_count < 0
    || ![result.available, result.deposit_held, result.in_transit_cost, result.total_funds,
      result.installment_occupied, result.open_difference,
      period.opening, period.inflow, period.outflow, period.net, period.adjustment, period.transfer_in, period.transfer_out].every(isDecimalString)
    || new Set(result.items.map((item) => item?.pool_id)).size !== result.items.length
    || !result.items.every((item) => item && Number.isSafeInteger(item.pool_id) && item.pool_id > 0
      && typeof item.pool_code === "string" && item.pool_code.trim() !== ""
      && typeof item.pool_name === "string" && item.pool_name.trim() !== ""
      && (item.status === "ACTIVE" || item.status === "DISABLED") && typeof item.is_default === "boolean"
      && (item.note === null || typeof item.note === "string")
      && [item.income, item.expense, item.transfer_in, item.transfer_out, item.cash_balance, item.available, item.deposit_held].every(isDecimalString))) {
    return false;
  }
  return true;
}

/** 资金账户读取域：资金账户主数据、余额明细与服务端汇总。 */
export function usePoolResources(active = true, overviewAllowed = true, needsOptions = false) {
  const [pools, setPools] = useState<Pool[]>([]);
  const [balances, setBalances] = useState<Record<number, PoolBalance>>({});
  const [overview, setOverview] = useState<FinanceOverview | null>(null);
  const [fundsReady, setFundsReady] = useState(false);
  const [fundsLoading, setFundsLoading] = useState(false);
  const [fundsError, setFundsError] = useState<NormalizedError | null>(null);
  const request = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const loadPools = useCallback(async () => {
    if (!mounted.current) return;
    const id = request.start();
    const isCurrent = () => mounted.current && request.isCurrent(id);
    setFundsReady(false);
    setFundsLoading(true);
    setFundsError(null);
    try {
      if (!overviewAllowed) {
        const options = needsOptions ? await poolsApi.list() : [];
        if (!isCurrent()) return;
        setPools(options);
        setOverview(null);
        setBalances({});
        setFundsReady(true);
        return;
      }
      const result = await readOverview();
      if (!validOverview(result)) throw new Error("资金总览汇总数据不完整");
      if (!isCurrent()) return;
      setPools(result.items.map((item) => ({ id: item.pool_id, code: item.pool_code, name: item.pool_name,
        status: item.status, is_default: item.is_default, note: item.note })));
      setBalances(Object.fromEntries(result.items.map((item) => [item.pool_id, item])));
      setOverview(result);
      setFundsReady(true);
    } catch (err) {
      if (isCurrent()) {
        request.onFailure(id, err, loadPools);
        setOverview(null);
        setFundsError(normalizeError(err));
      }
    } finally {
      if (isCurrent()) setFundsLoading(false);
    }
  }, [mounted, request, overviewAllowed, needsOptions]);

  const ready = fundsReady ? overview : null;
  // 按下时面板可能已隐藏挂载，在激活帧读取候选。只有实时核验能填充账户和操作数据。
  const initial = active && overviewAllowed && !fundsReady && !fundsError ? peekOverview() : undefined;
  const display = validOverview(initial) ? initial : null;
  const unavailable = fundsError ? "不可用" : "—";
  return {
    pools, balances, fundsReady, fundsLoading: fundsLoading || Boolean(display), fundsError, loadPools,
    overview: ready,
    // 刷新期间旧数据仅供总览展示，表单与下钻只能使用已就绪的数据。
    refreshingOverview: display ?? (fundsLoading && overviewAllowed ? overview : null),
    totalAvailable: ready?.available ?? unavailable,
    totalDeposit: ready?.deposit_held ?? unavailable,
  };
}
