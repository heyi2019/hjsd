import { createContext, useContext, useLayoutEffect, useState } from "react";
import { useSettingsResource } from "@/shared/state/useSettingsResource";

type ListKey = "games" | "users";
export const SettingsListPreviews = createContext<Map<ListKey, unknown> | null>(null);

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
