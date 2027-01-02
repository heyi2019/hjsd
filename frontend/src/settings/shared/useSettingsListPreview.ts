import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import { useSettingsResource } from "@/shared/state/useSettingsResource";

type ListKey = "games" | "users" | "roles" | "models" | "branding";
type PageKey = "audit" | "imports";
export const SettingsListPreviews = createContext<Map<ListKey | PageKey | "artworkModels", unknown> | null>(null);

/** 只保留设置页内上次成功的只读列表。重新挂载仍走完整请求，写操作继续受 loading 保护。 */
export function useSettingsListPreview<T>(
  key: ListKey,
  load: () => Promise<T>,
  options?: Parameters<typeof useSettingsResource>[1],
) {
  const cache = useContext(SettingsListPreviews);
  const [initial] = useState(() => ({ cache, load, rows: cache?.get(key) as T | undefined }));
  const resource = useSettingsResource(load, options);
  const { data, loading, error } = resource;
  useLayoutEffect(() => {
    if (!cache) return;
    // 进入后消费旧记录，刷新中离开或请求失败时不再传播过期数据。
    if (loading || error || data === null) cache.delete(key);
    else cache.set(key, data);
  }, [cache, key, loading, error, data]);
  const preview = initial.cache === cache && initial.load === load && loading && !error && data === null;
  return preview && initial.rows !== undefined ? { ...resource, data: initial.rows } : resource;
}

// 分页只保留最后一次成功查询。挂载时消费一次，翻页、筛选和写后刷新不使用旧页。
export function useSettingsPagePreview<T>(key: PageKey, query: string, loading: boolean) {
  const cache = useContext(SettingsListPreviews);
  const [initial] = useState(() => cache?.get(key) as { query: string; items: T[]; total: number } | undefined);
  const [entering, setEntering] = useState(loading);
  useLayoutEffect(() => {
    if (loading) cache?.delete(key);
    if (!loading || query !== initial?.query) setEntering(false);
  }, [cache, key, query, loading, initial]);
  const remember = useCallback((source: string, items: T[], total: number) => {
    cache?.set(key, { query: source, items, total });
  }, [cache, key]);
  return { preview: entering && loading && query === initial?.query ? initial : undefined, remember };
}
