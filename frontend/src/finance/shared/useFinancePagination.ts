import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { useMountedRef } from "../../shared/hooks/useMountedRef";
import { assertPageResponse } from "@/shared/lib/lists/pageResponse";

type PageRequest = { limit: number; offset: number };
type PageResult<T, S> = { items: T[]; total: number; totals?: S };

async function readPage<T, S>(fetchPage: (params: PageRequest) => Promise<PageResult<T, S>>, params: PageRequest): Promise<PageResult<T, S>> {
  const result = await fetchPage(params);
  assertPageResponse(result, "资金分页数据不完整，请重新加载");
  return result;
}

/** 资金域分页：旧请求失效、页大小变更及末页回退。 */
export function useFinancePagination<T, S = never>(fetchPage: (params: PageRequest) => Promise<PageResult<T, S>>, active = true, defaultSize = 10) {
  const [items, setItems] = useState<T[]>([]);
  const [totals, setTotals] = useState<S>();
  const [paging, setPaging] = useState({ page: 1, pageSize: defaultSize, total: 0 });
  const pagingRef = useRef(paging);
  pagingRef.current = paging;
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<NormalizedError | null>(null);
  const request = useRecoverableQuery(active);
  const mounted = useMountedRef();

  const read = useCallback(async (keepReady: boolean) => {
    if (!mounted.current) return;
    const id = request.start();
    const isCurrent = () => mounted.current && request.isCurrent(id);
    // 仅同一查询重新激活时沿用已就绪的结果。写后重读和翻页仍需等待新响应。
    if (!keepReady) setReady(false);
    setLoading(true);
    setError(null);
    try {
      let selected = pagingRef.current;
      let result = await readPage(fetchPage, { limit: selected.pageSize, offset: (selected.page - 1) * selected.pageSize });
      if (!isCurrent()) return;
      while (selected.page > Math.max(1, Math.ceil(result.total / selected.pageSize))) {
        const lastPage = Math.max(1, Math.ceil(result.total / selected.pageSize));
        selected = { ...selected, page: lastPage };
        result = await readPage(fetchPage, { limit: selected.pageSize, offset: (lastPage - 1) * selected.pageSize });
        if (!isCurrent()) return;
      }
      const next = { ...selected, total: result.total };
      pagingRef.current = next;
      setPaging(next);
      setItems(result.items);
      setTotals(result.totals);
      setReady(true);
    } catch (err) {
      if (isCurrent()) {
        setReady(false);
        request.onFailure(id, err, () => read(false));
        setError(normalizeError(err));
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [fetchPage, mounted, request]);

  const load = useCallback(() => read(false), [read]);
  const refresh = useCallback(() => read(true), [read]);

  const previousQuery = useRef(fetchPage);
  useLayoutEffect(() => {
    if (previousQuery.current === fetchPage) return;
    previousQuery.current = fetchPage;
    request.invalidate();
    pagingRef.current = { ...pagingRef.current, page: 1 };
    setPaging(pagingRef.current);
    setReady(false);
    if (active) void load();
  }, [fetchPage, request, active, load]);

  const manualPage = useRef(false);
  useEffect(() => {
    if (manualPage.current || pagingRef.current.pageSize === defaultSize) return;
    setReady(false);
    const next = { ...pagingRef.current, page: 1, pageSize: defaultSize };
    pagingRef.current = next;
    setPaging(next);
    if (active) void load();
  }, [defaultSize, active, load]);

  const setPage = (page: number, pageSize: number) => {
    if (!mounted.current) return;
    manualPage.current = true;
    const next = { ...pagingRef.current, page: pageSize === pagingRef.current.pageSize ? page : 1, pageSize };
    pagingRef.current = next;
    setPaging(next);
    void load();
  };
  return { items, totals, ready, loading, error, paging, load, refresh, setPage };
}
