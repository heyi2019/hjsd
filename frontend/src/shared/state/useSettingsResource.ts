import { useMountedRef } from "../hooks/useMountedRef";
import { useRecoverableQuery } from "../reload/useRecoverableQuery";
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
  const sequence = useRecoverableQuery(true);
  const loaded = useRef<(() => Promise<T>) | null>(null);
  const currentLoad = useRef(load);
  const onError = useRef(options.onError);
  const mounted = useMountedRef();
  useLayoutEffect(() => {
    currentLoad.current = load;
    loaded.current = null;
  }, [load]);
  useLayoutEffect(() => { onError.current = options.onError; }, [options.onError]);

  const reload = useCallback(async () => {
    if (!mounted.current || currentLoad.current !== load) return;
    const request = sequence.start();
    setState((previous) => previous.source === load
      ? { ...previous, loading: true }
      : { source: load, data: null, loading: true, error: null });
    try {
      const next = await load();
      if (mounted.current && sequence.isCurrent(request) && currentLoad.current === load) {
        loaded.current = load;
        setState({ source: load, data: next, loading: false, error: null });
      }
    } catch (cause) {
      if (mounted.current && sequence.isCurrent(request) && currentLoad.current === load) {
        // 只补读尚未初始化的设置。已有配置可能正在编辑，不自动覆盖。
        if (loaded.current !== load) sequence.onFailure(request, cause, reload);
        const normalized = normalizeError(cause);
        setState((previous) => ({ ...previous, error: normalized, loading: false }));
        onError.current?.(normalized);
      }
    }
  }, [load, mounted, sequence]);

  useEffect(() => {
    void reload();
    return () => { sequence.invalidate(); };
  }, [reload, sequence]);

  return state.source === load
    ? { data: state.data, loading: state.loading, error: state.error, reload }
    : { data: null, loading: true, error: null, reload };
}
