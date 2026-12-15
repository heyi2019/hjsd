import { useCallback, useEffect, useMemo, useState } from "react";
import { normalizeError, type NormalizedError } from "../../api/client";
import { useRequestSession } from "../../hooks/useLatestRequest";

export function usePartyOptionSearch<Row>(
  load: (keyword: string, isCurrent: () => boolean) => Promise<Row[]>,
  enabled = true,
  invalidResponseMessage = "搜索数据不完整，请重新加载",
) {
  const [query, setQuery] = useState({ keyword: "" });
  const requestKey = useMemo(() => ({ query, load }), [query, load]);
  const session = useRequestSession(enabled ? requestKey : null);
  const search = useCallback((keyword: string) => setQuery({ keyword: keyword.trim() }), []);
  const retry = useCallback(() => setQuery(current => ({ ...current })), []);
  const [result, setResult] = useState<{
    requestKey: typeof requestKey;
    rows: Row[];
    error?: NormalizedError;
  } | null>(null);
  useEffect(() => {
    if (!enabled) {
      setResult(null);
      return;
    }
    const token = session.start();
    const timer = setTimeout(async () => {
      try {
        const rows = await load(query.keyword, () => session.isCurrent(token));
        if (session.isCurrent(token)) {
          if (!Array.isArray(rows)) throw new Error(invalidResponseMessage);
          setResult({ requestKey, rows });
        }
      } catch (cause) {
        if (session.isCurrent(token)) setResult({ requestKey, rows: [], error: normalizeError(cause) });
      }
    }, query.keyword ? 250 : 0);
    return () => clearTimeout(timer);
  }, [enabled, invalidResponseMessage, load, query, requestKey, session]);

  const current = enabled && result?.requestKey === requestKey ? result : null;
  return {
    rows: current?.rows ?? [],
    error: current?.error ?? null,
    loading: enabled && !current,
    search,
    retry,
  };
}
