import { activePoolList } from "@/shared/lib/referenceOptions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeError } from "../../../../shared/api/client";
import { gameTypesApi } from "../../../../shared/api/misc.api";
import { poolsApi } from "../../../../shared/api/pools.api";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { useEmployeeOptions } from "../../../../shared/hooks/useEmployeeOptions";
import { useReferenceList } from "../../../../shared/hooks/useReferenceList";

const listGames = () => gameTypesApi.list({ include_inactive: false });
const freshGames = () => gameTypesApi.list({ include_inactive: false }, { fresh: true });
const freshPools = () => poolsApi.list({ fresh: true });

/** 各项资料独立跟踪错误和重连，避免单项失败导致整组重复请求。 */
export function useCreateBusinessLookups(open: boolean) {
  const poolList = useReferenceList("pools", poolsApi.list, false);
  const games = useReferenceList("gameTypes", listGames, false);
  const employees = useEmployeeOptions();
  const [loadError, setLoadError] = useState<{ message: string; code?: string } | null>(null);
  const { run, pending } = useAsyncAction();
  const pools = useMemo(() => activePoolList(poolList.items), [poolList.items]);
  const { reload: reloadPools } = poolList;
  const { reload: reloadGames } = games;
  const { reload: reloadEmployees } = employees;

  const initialized = useRef(false);
  useEffect(() => () => { initialized.current = false; }, []);
  useEffect(() => {
    // 关闭时只做首次预加载，每次打开都取最新账户及游戏渠道。
    if (!open && initialized.current) return;
    initialized.current = true;
    void reloadPools(open ? freshPools : undefined).catch(() => undefined);
    void reloadGames(open ? freshGames : undefined).catch(() => undefined);
  }, [open, reloadPools, reloadGames]);

  const retryLookups = useCallback(async () => {
    await run(() => Promise.allSettled([
      reloadPools(open ? freshPools : undefined),
      reloadGames(open ? freshGames : undefined),
      reloadEmployees(),
    ]));
  }, [run, open, reloadPools, reloadGames, reloadEmployees]);

  const cause = poolList.error ?? games.error ?? employees.error;
  const lookupError = useMemo(() => cause ? normalizeError(cause) : null, [cause]);
  return {
    pools,
    gameTypes: games.items,
    employees: employees.activeEmployees,
    loadError: loadError ?? lookupError,
    setLoadError,
    canRetryLookups: Boolean(lookupError && !loadError),
    lookupLoading: pending || poolList.loading || games.loading || employees.loading,
    retryLookups,
  };
}
