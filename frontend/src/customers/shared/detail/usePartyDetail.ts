import { useCallback, useEffect, useState } from "react";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";

type Selection<Id> = { id: Id };

export function usePartyDetail<T, Id extends string | number>(selection: Selection<Id> | null, fetchDetail: (id: Id, signal: AbortSignal) => Promise<T>, keepCurrent = false) {
  const request = useRecoverableQuery(selection !== null);
  const [state, setState] = useState<{
    selection: Selection<Id>;
    data: T | null;
    error: NormalizedError | null;
    loading: boolean;
  } | null>(null);

  const loadDetail = useCallback(async () => {
    if (!selection) return;
    const { token, signal } = request.startRead();
    setState(previous => ({
      selection, data: keepCurrent && previous?.selection === selection ? previous.data : null,
      error: null, loading: true,
    }));
    try {
      const data = await fetchDetail(selection.id, signal);
      if (request.isCurrent(token)) setState({ selection, data, error: null, loading: false });
    } catch (error) {
      request.onFailure(token, error, loadDetail);
      if (request.isCurrent(token)) setState({ selection, data: null, error: normalizeError(error), loading: false });
    }
  }, [fetchDetail, request, selection, keepCurrent]);

  useEffect(() => {
    if (!selection) return;
    void loadDetail();
    return request.invalidate;
  }, [selection, loadDetail, request]);

  function clearDetail() {
    request.invalidate();
    setState(null);
  }

  const current = state?.selection === selection ? state : null;
  return {
    detailData: current?.data ?? null,
    detailError: current?.error ?? null,
    detailLoading: Boolean(selection) && (!current || current.loading),
    loadDetail,
    clearDetail,
  };
}
