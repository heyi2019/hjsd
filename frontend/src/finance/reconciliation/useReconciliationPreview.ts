import { useCallback, useEffect, useState } from "react";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import type { Reconciliation } from "../../shared/api/types/finance";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { isMoneyString, sumMoney } from "../../shared/lib/money";

/** 预览当前账户和日期的余额，并隔离过期请求。 */
export function useReconciliationPreview({ open, poolId, date, statement, lookupRecord, clearError }: {
  open: boolean;
  poolId?: number;
  date?: string;
  statement?: string;
  lookupRecord: boolean;
  clearError: () => void;
}) {
  const key = open && poolId && date ? `${poolId}:${date}` : "";
  const session = useRequestSession(key);
  const [preview, setPreview] = useState<{ key: string; balance?: string; record?: Reconciliation; error?: string; reasonRequested?: boolean }>({ key: "" });
  const refreshPreview = useCallback((reasonRequested = false) => {
    if (!key || !poolId || !date) {
      setPreview({ key: "" });
      return;
    }
    const token = session.start();
    setPreview({ key, reasonRequested });
    void (async () => {
      try {
        const [result, page] = await Promise.all([
          reconciliationsApi.preview(poolId, date),
          lookupRecord ? reconciliationsApi.page({ pool_id: poolId, start: date, end: date, limit: 1, offset: 0 })
            .catch(() => null) : undefined,
        ]);
        if (lookupRecord && !Array.isArray(page?.items)) {
          if (session.isCurrent(token)) setPreview({ key, error: "已有对账记录查询失败", reasonRequested });
          return;
        }
        const record = page?.items.find(row => row.pool_id === poolId && row.reconciled_on === date);
        if (!isMoneyString(result?.system_balance)) throw new Error("系统余额数据不完整");
        if (session.isCurrent(token)) setPreview({ key, record, balance: result.system_balance });
      } catch {
        if (session.isCurrent(token)) setPreview({ key, error: "系统余额加载失败", reasonRequested });
      }
    })();
  }, [key, poolId, date, lookupRecord, session]);
  useEffect(() => {
    if (open) clearError();
    refreshPreview();
  }, [open, clearError, refreshPreview]);
  const balance = preview.key === key ? preview.balance : undefined;
  const difference = balance && isMoneyString(statement)
    ? sumMoney([statement, balance.startsWith("-") ? balance.slice(1) : `-${balance}`]) : undefined;
  const showReason = difference !== undefined ? difference !== "0.00" : preview.key === key && preview.reasonRequested;
  const loadingMessage = !key ? "请选择资金账户和日期" : preview.error && preview.key === key ? "加载失败" : "加载中…";
  const error = preview.key === key ? preview.error : undefined;
  const retry = () => refreshPreview(preview.reasonRequested);
  const onSubmitReasonError = (clearReason: () => void) => {
    const token = session.current();
    return (balanceChanged: boolean) => {
      if (!session.isCurrent(token)) return;
      if (balanceChanged) clearReason();
      refreshPreview(true);
    };
  };
  return { record: preview.key === key ? preview.record : undefined, balance, difference, showReason, loadingMessage, error, retry, onSubmitReasonError };

}
