import { useEffect, useReducer, useState } from "react";
import { normalizeError, type NormalizedError } from "../api/client";
import { subscribeReferenceDataChanged, type ReferenceData } from "../state/referenceDataEvents";
import { retryReferenceOnReconnect } from "./connectionRecovery";

/** 同一作用域内支持变更刷新、手动重试和网络恢复。切换或关闭后忽略旧响应。 */
export function useScopedReference<T>(
  resource: ReferenceData,
  scope: string | undefined,
  load: (scope: string) => Promise<T>,
  fallback: T,
) {
  const [revision, retry] = useReducer((value: number) => value + 1, 0);
  const [state, setState] = useState<{
    scope: string; data: T; loading: boolean; error: NormalizedError | null;
  } | null>(null);

  useEffect(() => {
    if (!scope) {
      setState(null);
      return;
    }
    let active = true;
    let cancelRetry: (() => void) | undefined;
    const unsubscribe = subscribeReferenceDataChanged(resource, () => retry());
    setState((previous) => ({
      scope, data: previous?.scope === scope ? previous.data : fallback, loading: true, error: null,
    }));
    async function refresh(key: string) {
      try {
        const data = await load(key);
        if (active) setState({ scope: key, data, loading: false, error: null });
      } catch (cause) {
        if (!active) return;
        cancelRetry = retryReferenceOnReconnect(cause, () => retry());
        setState({ scope: key, data: fallback, loading: false, error: normalizeError(cause) });
      }
    }
    void refresh(scope);
    return () => {
      active = false;
      cancelRetry?.();
      unsubscribe();
    };
  }, [resource, scope, load, fallback, revision]);

  const current = state?.scope === scope ? state : null;
  return {
    data: current?.data ?? fallback,
    loading: Boolean(scope && (!current || current.loading)),
    error: current?.error ?? null,
    retry,
  };
}
