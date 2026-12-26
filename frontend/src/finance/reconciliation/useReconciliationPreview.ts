import { useCallback, useEffect, useState } from "react";
import { reconciliationsApi } from "../../shared/api/reconciliations.api";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { isMoneyString, sumMoney } from "../../shared/lib/money";

/** 预览当前账户和日期的余额，并隔离过期请求。 */
export function useReconciliationPreview({ open, poolId, date, statement, clearError }: {
  open: boolean;
  poolId?: number;
  date?: string;
  statement?: string;
  clearError: () => void;
}) {
  const key = open && poolId && date ? `${poolId}:${date}` : "";
  const session = useRequestSession(key);
  const [preview, setPreview] = useState<{ key: string; balance?: string; error?: boolean; reasonRequested?: boolean }>({ key: "" });
  const refreshPreview = useCallback((reasonRequested = false) => {
    if (!key || !poolId || !date) {
      setPreview({ key: "" });
      return;
    }
    const token = session.start();
    setPreview({ key, reasonRequested });
    void (async () => {
      try {
        const result = await reconciliationsApi.preview(poolId, date);
        if (!isMoneyString(result?.system_balance)) throw new Error("系统余额数据不完整");
        if (session.isCurrent(token)) setPreview({ key, balance: result.system_balance });
      } catch {
        if (session.isCurrent(token)) setPreview({ key, error: true, reasonRequested });
      }
    })();
  }, [key, poolId, date, session]);
  useEffect(() => {
    if (open) clearError();
    refreshPreview();
  }, [open, clearError, refreshPreview]);
  const balance = preview.key === key ? preview.balance : undefined;
  const difference = balance && isMoneyString(statement)
    ? sumMoney([statement, balance.startsWith("-") ? balance.slice(1) : `-${balance}`]) : undefined;
  const showReason = difference !== undefined ? difference !== "0.00" : preview.key === key && preview.reasonRequested;
  const loadingMessage = !key ? "请选择资金账户和日期" : preview.error && preview.key === key ? "加载失败" : "加载中…";
  const hasError = Boolean(preview.error && preview.key === key);
  const retry = () => refreshPreview(preview.reasonRequested);
  const onSubmitReasonError = (clearReason: () => void) => {
    const token = session.current();
    return (balanceChanged: boolean) => {
      if (!session.isCurrent(token)) return;
      if (balanceChanged) clearReason();
      refreshPreview(true);
    };
  };
  return { balance, difference, showReason, loadingMessage, hasError, retry, onSubmitReasonError };

}
