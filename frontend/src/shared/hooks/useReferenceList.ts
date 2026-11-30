import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { subscribeReferenceDataChanged, type ReferenceData } from "../state/referenceDataEvents";

/** 仅在资料被读取过时跟随变更刷新，并忽略变更前发出的旧请求。 */
export function useReferenceList<T>(resource: ReferenceData, list: () => Promise<T[]>, autoLoad = true) {
  const [state, setState] = useState<{
    resource: ReferenceData; list: () => Promise<T[]>; items: T[];
    error: unknown; settled: boolean; loading: boolean;
  }>(() => ({ resource, list, items: [], error: null, settled: false, loading: autoLoad }));
  const sequence = useRef(0);
  const mounted = useRef(false);
  const requested = useRef<{ resource: ReferenceData; list: () => Promise<T[]> } | null>(null);
  const currentSource = useRef<{ resource: ReferenceData; list: () => Promise<T[]> } | null>(null);

  useLayoutEffect(() => {
    currentSource.current = { resource, list };
    setState((previous) => previous.resource === resource && previous.list === list
      ? previous
      : { resource, list, items: [], error: null, settled: false, loading: autoLoad });
    return () => { currentSource.current = null; };
  }, [resource, list, autoLoad]);

  const reload = useCallback(async (load: () => Promise<T[]> = list) => {
    if (!mounted.current || currentSource.current?.resource !== resource || currentSource.current.list !== list) return [];
    requested.current = { resource, list };
    const request = ++sequence.current;
    const isCurrent = () => mounted.current && request === sequence.current
      && currentSource.current?.resource === resource && currentSource.current.list === list;
    setState((previous) => previous.resource === resource && previous.list === list
      ? { ...previous, loading: true }
      : { resource, list, items: [], error: null, settled: false, loading: true });
    try {
      const next = await load();
      if (!Array.isArray(next)) throw new Error("基础资料数据不完整，请重新加载");
      if (!isCurrent()) return [];
      setState({ resource, list, items: next, error: null, settled: true, loading: false });
      return next;
    } catch (cause) {
      if (!isCurrent()) return [];
      setState((previous) => ({ ...previous, error: cause, settled: true, loading: false }));
      throw cause;
    }
  }, [list, resource]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeReferenceDataChanged(resource, () => {
      if (requested.current?.resource === resource && requested.current.list === list) void reload().catch(() => undefined);
    });
    if (autoLoad) void reload().catch(() => undefined);
    return () => {
      mounted.current = false;
      sequence.current += 1;
      unsubscribe();
    };
  }, [autoLoad, reload, resource]);

  return state.resource === resource && state.list === list
    ? { items: state.items, error: state.error, settled: state.settled, loading: state.loading, reload }
    : { items: [] as T[], error: null, settled: false, loading: autoLoad, reload };
}
