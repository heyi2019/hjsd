import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeError } from "../../../shared/api/client";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";

type SummaryFilters = NonNullable<Parameters<typeof ordersApi.ledgerSummary>[0]>;

export function useLedgerSummary(queryFilters: SummaryFilters, ready: boolean, searchRevision: number) {
  const [ledgerSummary, setLedgerSummary] = useState<Awaited<ReturnType<typeof ordersApi.ledgerSummary>> | null>(null);
  const [gameTypes, setGameTypes] = useState<string[]>([]);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<{ message: string; code?: string } | null>(null);
  const previousQuery = useRef<{ keyword: string | undefined; filters: string; revision: number } | null>(null);
  const request = useLatestRequest();

  const loadSummary = useCallback(async () => {
    const requestId = request.start();
    setSummaryLoading(true);
    setLedgerSummary(null);
    try {
      const result = await ordersApi.ledgerSummary(queryFilters);
      if (!request.isCurrent(requestId)) return;
      setLedgerSummary(result);
      setGameTypes(result.game_types);
      setSummaryError(null);
    } catch (error) {
      if (request.isCurrent(requestId)) setSummaryError(normalizeError(error));
    } finally {
      if (request.isCurrent(requestId)) setSummaryLoading(false);
    }
  }, [queryFilters, request]);

  useEffect(() => {
    if (!ready) {
      previousQuery.current = null;
      return request.invalidate;
    }
    setSummaryLoading(true);
    setLedgerSummary(null);
    const { keyword, ...otherFilters } = queryFilters;
    const filters = JSON.stringify(otherFilters);
    const previous = previousQuery.current;
    const debounceSearch = previous !== null && previous.revision === searchRevision && previous.filters === filters && previous.keyword !== keyword;
    previousQuery.current = { keyword, filters, revision: searchRevision };
    const timer = debounceSearch ? window.setTimeout(() => void loadSummary(), 250) : undefined;
    if (!debounceSearch) void loadSummary();
    return () => {
      request.invalidate();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [ready, loadSummary, queryFilters, searchRevision, request]);

  return { ledgerSummary, gameTypes, summaryLoading, summaryError, loadSummary };
}
