import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeReferenceDataChanged, type ReferenceData } from "../state/referenceDataEvents";

/** 仅在资料被读取过时跟随变更刷新，并忽略变更前发出的旧请求。 */
export function useReferenceList<T>(resource: ReferenceData, list: () => Promise<T[]>, autoLoad = true) {
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [settled, setSettled] = useState(false);
  const [loading, setLoading] = useState(autoLoad);
  const sequence = useRef(0);
  const mounted = useRef(false);
  const requested = useRef(false);

  const reload = useCallback(async (load: () => Promise<T[]> = list) => {
    requested.current = true;
    const request = ++sequence.current;
    if (mounted.current) setLoading(true);
    try {
      const next = await load();
      if (!Array.isArray(next)) throw new Error("基础资料数据不完整，请重新加载");
      if (mounted.current && request === sequence.current) {
        setItems(next);
        setError(null);
        setSettled(true);
      }
      return next;
    } catch (cause) {
      if (!mounted.current || request !== sequence.current) return [];
      setError(cause);
      setSettled(true);
      throw cause;
    } finally {
      if (mounted.current && request === sequence.current) setLoading(false);
    }
  }, [list]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeReferenceDataChanged(resource, () => {
      if (requested.current) void reload().catch(() => undefined);
    });
    if (autoLoad) void reload().catch(() => undefined);
    return () => {
      mounted.current = false;
      sequence.current += 1;
      unsubscribe();
    };
  }, [autoLoad, reload, resource]);

  return { items, error, settled, loading, reload };
}
