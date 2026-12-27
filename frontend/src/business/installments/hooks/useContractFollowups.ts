import { useDeviceDay } from "@/shared/hooks/useDayPeriod";
import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { installmentsApi } from "@/shared/api/installments.api";
import type { CollectionFollowup, Installment } from "@/shared/api/types/installments";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

// 只在同一用户、工作室和合约的已展开视图间合并在途查询，不保留结果或草稿。
type Readers = {
  listeners: Set<() => void>;
  pending?: { version: string; promise: Promise<CollectionFollowup[]> };
};
const readers = new Map<string, Readers>();

function readHistory(scope: string, id: number, version: string) {
  const group = readers.get(scope);
  if (!group) return installmentsApi.followups(id);
  if (group.pending?.version === version) return group.pending.promise;
  const promise = installmentsApi.followups(id).finally(() => {
    if (group.pending?.promise === promise) group.pending = undefined;
  });
  group.pending = { version, promise };
  return promise;
}

export function useContractFollowups(contract: Installment, scope: string, expanded: boolean) {
  // 到期承诺跨日后可能已失约，即使合约版本和已收金额都未变化。
  const day = useDeviceDay(expanded);
  const version = JSON.stringify([day, contract.revision, contract.paid_amount, contract.remaining_receivable, contract.status]);
  const request = useRequestSession(expanded ? version : null);
  const [history, setHistory] = useState<CollectionFollowup[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NormalizedError | null>(null);

  const reload = useCallback(async () => {
    const token = request.start();
    setLoading(true);
    setError(null);
    try {
      const rows = await readHistory(scope, contract.id, version);
      if (request.isCurrent(token)) setHistory(rows);
    } catch (cause) {
      if (request.isCurrent(token)) setError(normalizeError(cause));
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [contract.id, request, scope, version]);

  useEffect(() => {
    if (!expanded) return;
    const group = readers.get(scope) ?? { listeners: new Set<() => void>() };
    readers.set(scope, group);
    group.listeners.add(reload);
    void reload();
    return () => {
      group.listeners.delete(reload);
      if (!group.listeners.size) readers.delete(scope);
    };
  }, [expanded, scope, reload]);

  const invalidate = () => {
    const group = readers.get(scope);
    if (!group) return;
    group.pending = undefined;
    for (const refresh of group.listeners) refresh();
  };
  return { rows: history ?? [], loaded: history !== null, loading, error, reload, invalidate };
}
