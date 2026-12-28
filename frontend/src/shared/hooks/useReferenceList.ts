import { createReferenceRecovery } from "../reload/connectionRecovery";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { subscribeReferenceDataChanged, type ReferenceData } from "../state/referenceDataEvents";

type ReferenceSource<T> = { resource: ReferenceData; list: () => Promise<T[]> };
type ReferenceListState<T> = ReferenceSource<T> & { items: T[]; error: unknown; settled: boolean; loading: boolean };

function sameSource<T>(left: ReferenceSource<T> | null, right: ReferenceSource<T>): boolean {
  return left?.resource === right.resource && left.list === right.list;
}

/** 仅在资料被读取过时跟随变更刷新，并忽略变更前发出的旧请求。 */
export function useReferenceList<T>(resource: ReferenceData, list: () => Promise<T[]>, autoLoad = true) {
  const [state, setState] = useState<ReferenceListState<T>>(() => ({ resource, list, items: [], error: null, settled: false, loading: autoLoad }));
  const recovery = useMemo(createReferenceRecovery, [resource, list]);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const requested = useRef<ReferenceSource<T> | null>(null);
  const currentSource = useRef<ReferenceSource<T> | null>(null);

  useLayoutEffect(() => {
    currentSource.current = { resource, list };
    setState((previous) => sameSource(previous, { resource, list })
      ? previous
      : { resource, list, items: [], error: null, settled: false, loading: autoLoad });
    return () => { currentSource.current = null; };
  }, [resource, list, autoLoad]);

  const reload = useCallback(async (load: () => Promise<T[]> = list) => {
    if (!mounted.current || !sameSource(currentSource.current, { resource, list })) return [];
    recovery.beginRead();
    requested.current = { resource, list };
    const request = ++sequence.current;
    const isCurrent = () => mounted.current && request === sequence.current
      && sameSource(currentSource.current, { resource, list });
    setState((previous) => sameSource(previous, { resource, list })
      ? { ...previous, loading: true }
      : { resource, list, items: [], error: null, settled: false, loading: true });
    try {
      const next = await load();
      if (!Array.isArray(next)) throw new Error("基础资料数据不完整，请重新加载");
      if (!isCurrent()) return [];
      recovery.reset();
      setState({ resource, list, items: next, error: null, settled: true, loading: false });
      return next;
    } catch (cause) {
      if (!isCurrent()) return [];
      recovery.wait(cause, () => { void reload(load).catch(() => undefined); });
      setState((previous) => ({ ...previous, error: cause, settled: true, loading: false }));
      throw cause;
    }
  }, [list, resource, recovery]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeReferenceDataChanged(resource, (_, read) => {
      if (sameSource(requested.current, { resource, list })) void reload(() => read(list)).catch(() => undefined);
    });
    if (autoLoad) void reload().catch(() => undefined);
    else setState((previous) => sameSource(previous, { resource, list }) && previous.loading
      ? { ...previous, loading: false }
      : previous);
    return () => {
      recovery.cancel();
      mounted.current = false;
      sequence.current += 1;
      unsubscribe();
    };
  }, [autoLoad, reload, resource, recovery]);

  return sameSource(state, { resource, list })
    ? { items: state.items, error: state.error, settled: state.settled, loading: state.loading, reload }
    : { items: [] as T[], error: null, settled: false, loading: autoLoad, reload };
}
