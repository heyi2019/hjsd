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
  return { key, preview, balance, difference, showReason, session, refreshPreview };
}
