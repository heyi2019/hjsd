import { useEffect, useMemo, useReducer, useState } from "react";
import { normalizeError, type NormalizedError } from "../api/client";
import { subscribeReferenceDataChanged, type ReferenceData } from "../state/referenceDataEvents";
import { createReferenceRecovery } from "./connectionRecovery";

/** 同一作用域内支持变更刷新、手动重试和网络恢复。切换或关闭后忽略旧响应。 */
export function useScopedReference<T>(
  resource: ReferenceData,
  scope: string | undefined,
  load: (scope: string) => Promise<T>,
  fallback: T,
  peek?: (scope: string) => T | undefined,
) {
  const recovery = useMemo(createReferenceRecovery, [resource, scope, load]);
  const [revision, retry] = useReducer((value: number) => value + 1, 0);
  const [state, setState] = useState<{
    scope: string; data: T; loading: boolean; error: NormalizedError | null;
  } | null>(() => {
    const data = scope && peek ? peek(scope) : undefined;
    return scope && data !== undefined ? { scope, data, loading: false, error: null } : null;
  });

  useEffect(() => {
    if (!scope) {
      setState(null);
      return;
    }
    let active = true;
    const unsubscribe = subscribeReferenceDataChanged(resource, () => retry());
    // 命中客户端有效期内的同一份配置时跳过占位和重复装配。重试、配置变更仍走正式读取。
    if (revision === 0 && peek && state?.scope === scope && !state.loading && !state.error && peek(scope) === state.data) {
      return unsubscribe;
    }
    setState((previous) => ({
      scope, data: previous?.scope === scope ? previous.data : fallback, loading: true, error: null,
    }));
    async function refresh(key: string) {
      try {
        const data = await load(key);
        if (!active) return;
        recovery.reset();
        setState({ scope: key, data, loading: false, error: null });
      } catch (cause) {
        if (!active) return;
        recovery.wait(cause, retry);
        setState({ scope: key, data: fallback, loading: false, error: normalizeError(cause) });
      }
    }
    recovery.beginRead();
    void refresh(scope);
    return () => {
      active = false;
      recovery.cancel();
      unsubscribe();
    };
  }, [resource, scope, load, fallback, revision, recovery, peek]);

  const current = state?.scope === scope ? state : null;
  return {
    data: current?.data ?? fallback,
    loading: Boolean(scope && (!current || current.loading)),
    error: current?.error ?? null,
    retry,
  };
}
