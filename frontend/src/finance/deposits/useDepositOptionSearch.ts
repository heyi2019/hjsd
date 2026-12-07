import { useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export function useDepositOptionSearch<Row>(load: (keyword: string, isCurrent: () => boolean) => Promise<Row[]>, enabled = true) {
  const [query, setQuery] = useState({ keyword: "" });
  const session = useRequestSession(enabled ? query : null);
  const [result, setResult] = useState<{
    query: typeof query;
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
          if (!Array.isArray(rows)) throw new Error("押金搜索数据不完整，请重新加载");
          setResult({ query, rows });
        }
      } catch (cause) {
        if (session.isCurrent(token)) setResult({ query, rows: [], error: normalizeError(cause) });
      }
    }, query.keyword ? 250 : 0);
    return () => clearTimeout(timer);
  }, [enabled, load, query, session]);

  const current = enabled && result?.query === query ? result : null;
  return {
    rows: current?.rows ?? [],
    error: current?.error ?? null,
    loading: enabled && !current,
    search: (keyword: string) => setQuery({ keyword: keyword.trim() }),
    retry: () => setQuery({ ...query }),
  };
}
