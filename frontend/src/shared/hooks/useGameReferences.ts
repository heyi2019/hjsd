import { useCallback, useMemo } from "react";
import { gameTypesApi } from "../api/misc.api";
import { normalizeError } from "../api/client";
import { useReferenceList } from "./useReferenceList";
import { useOptionSet } from "../lib/optionSets";

const loadGameTypes = async () => {
  const items = await gameTypesApi.list({ include_inactive: true });
  if (!Array.isArray(items)) throw new Error("游戏类型列表数据不完整，请重新加载");
  return items;
};

/** 游戏和渠道编码用于存储；业务页面通过此处统一显示名称。 */
export function useGameReferences() {
  const { items: data, loading, error: cause, reload: reloadList } = useReferenceList("gameTypes", loadGameTypes);
  const error = useMemo(() => cause ? normalizeError(cause) : null, [cause]);
  // 调用方通过 error 显示错误，保留原有手动刷新接口。
  const reload = useCallback(async () => {
    await reloadList().catch(() => undefined);
  }, [reloadList]);
  const archive = useOptionSet("GAME_REFERENCE_ARCHIVE");
  const { games, channels } = useMemo(() => {
    const games = new Map<string, string>();
    const channels = new Map<string, string>();
    for (const item of archive ?? []) {
      (item.value.startsWith("game_") ? games : channels).set(item.value, item.label);
    }
    for (const item of data) {
      games.set(item.value, item.name);
      for (const region of item.channel_regions ?? []) channels.set(region.value, region.label);
    }
    return { games, channels };
  }, [data, archive]);
  const gameLabel = useCallback((value: string) => games.get(value) ?? value, [games]);
  const channelLabel = useCallback((value: string) => channels.get(value) ?? value, [channels]);
  return { data, loading, error, reload, gameLabel, channelLabel };
}
