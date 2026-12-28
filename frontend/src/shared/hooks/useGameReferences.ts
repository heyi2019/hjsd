import { useCallback, useMemo } from "react";
import { gameTypesApi } from "../api/misc.api";
import { normalizeError } from "../api/client";
import { useReferenceList } from "./useReferenceList";
import { useOptionSet } from "../lib/options/optionSets";

const loadGameTypes = async () => {
  const items = await gameTypesApi.list({ include_inactive: true });
  if (!Array.isArray(items)) throw new Error("游戏类型列表数据不完整，请重新加载");
  return items;
};

const emptyArchive: NonNullable<ReturnType<typeof useOptionSet>> = [];
const indexedReferences = new WeakMap<
  Awaited<ReturnType<typeof loadGameTypes>>,
  WeakMap<typeof emptyArchive, { games: Map<string, string>; channels: Map<string, string> }>
>();

/** 游戏和渠道编码用于存储；业务页面通过此处统一显示名称。 */
export function useGameReferences(autoLoad = true) {
  const { items: data, loading, error: cause, reload: reloadList } = useReferenceList("gameTypes", loadGameTypes, autoLoad);
  const error = useMemo(() => cause ? normalizeError(cause) : null, [cause]);
  // 调用方通过 error 显示错误，保留原有手动刷新接口。
  const reload = useCallback(async () => {
    await reloadList().catch(() => undefined);
  }, [reloadList]);
  const archive = useOptionSet("GAME_REFERENCE_ARCHIVE");
  const { games, channels } = useMemo(() => {
    const options = archive ?? emptyArchive;
    let byArchive = indexedReferences.get(data);
    if (!byArchive) {
      byArchive = new WeakMap();
      indexedReferences.set(data, byArchive);
    }
    const cached = byArchive.get(options);
    if (cached) return cached;
    const games = new Map<string, string>();
    const channels = new Map<string, string>();
    for (const item of options) {
      (item.value.startsWith("game_") ? games : channels).set(item.value, item.label);
    }
    for (const item of data) {
      games.set(item.value, item.name);
      for (const region of item.channel_regions ?? []) channels.set(region.value, region.label);
    }
    const result = { games, channels };
    byArchive.set(options, result);
    return result;
  }, [data, archive]);
  const gameLabel = useCallback((value: string) => games.get(value) ?? value, [games]);
  const channelLabel = useCallback((value: string) => channels.get(value) ?? value, [channels]);
  return { data, loading, error, reload, gameLabel, channelLabel };
}
