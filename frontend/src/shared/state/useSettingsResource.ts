import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { normalizeError, type NormalizedError } from "../api/client";

interface SettingsResourceState<T> {
  data: T | null;
  loading: boolean;
  error: NormalizedError | null;
  reload: () => Promise<void>;
}

interface SettingsResourceOptions {
  onError?: (error: NormalizedError) => void;
}

/**
 * 设置面板的只读资源加载器。
 * 面板只负责提供 load 函数和渲染结果，加载、错误与重试状态在这里统一维护。
 */
export function useSettingsResource<T>(
  load: () => Promise<T>,
  options: SettingsResourceOptions = {},
): SettingsResourceState<T> {
  const [state, setState] = useState<{ source: () => Promise<T>; data: T | null; loading: boolean; error: NormalizedError | null }>(
    () => ({ source: load, data: null, loading: true, error: null }),
  );
  const sequence = useRef(0);
  const currentLoad = useRef(load);
  const onError = useRef(options.onError);
  const mounted = useRef(false);
  useLayoutEffect(() => { currentLoad.current = load; }, [load]);
  useLayoutEffect(() => { onError.current = options.onError; }, [options.onError]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const reload = useCallback(async () => {
    if (!mounted.current || currentLoad.current !== load) return;
    const request = ++sequence.current;
    setState((previous) => previous.source === load
      ? { ...previous, loading: true }
      : { source: load, data: null, loading: true, error: null });
    try {
      const next = await load();
      if (mounted.current && request === sequence.current && currentLoad.current === load) {
        setState({ source: load, data: next, loading: false, error: null });
      }
    } catch (cause) {
      if (mounted.current && request === sequence.current && currentLoad.current === load) {
        const normalized = normalizeError(cause);
        setState((previous) => ({ ...previous, error: normalized, loading: false }));
        onError.current?.(normalized);
      }
    }
  }, [load]);

  useEffect(() => {
    void reload();
    return () => { sequence.current += 1; };
  }, [reload]);

  return state.source === load
    ? { data: state.data, loading: state.loading, error: state.error, reload }
    : { data: null, loading: true, error: null, reload };
}
