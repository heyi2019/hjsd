import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { installmentsApi } from "@/shared/api/installments.api";
import type { CollectionFollowup, Installment } from "@/shared/api/types/installments";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

// 同一合约可同时显示在展开行和详情弹窗。只广播失效，不跨用户共享记录或草稿。
const listeners = new Set<(scope: string) => void>();

export function useContractFollowups(contract: Installment, scope: string, expanded: boolean) {
  const request = useRequestSession(expanded);
  const [history, setHistory] = useState<CollectionFollowup[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalizedError | null>(null);

  const reload = useCallback(async () => {
    const token = request.start();
    setLoading(true);
    setError(null);
    try {
      const rows = await installmentsApi.followups(contract.id);
      if (request.isCurrent(token)) setHistory(rows);
    } catch (cause) {
      if (request.isCurrent(token)) setError(normalizeError(cause));
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [contract.id, request]);

  useEffect(() => {
    if (!expanded) return;
    void reload();
    const refresh = (changed: string) => {
      if (changed === scope) void reload();
    };
    listeners.add(refresh);
    return () => { listeners.delete(refresh); };
  }, [expanded, scope, reload, contract.revision, contract.paid_amount, contract.remaining_receivable, contract.status]);

  const invalidate = () => {
    for (const refresh of listeners) refresh(scope);
  };
  return { rows: history ?? [], loaded: history !== null, loading, error, reload, invalidate };
}
