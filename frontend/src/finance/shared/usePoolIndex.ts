import { useMemo } from "react";
import type { Pool } from "../../shared/api/types/finance";
import { distinguishPools } from "./poolOptions";

/** 历史流水仍显示停用账户，操作资格单独按启用状态判断。 */
export function usePoolIndex(pools: readonly Pool[]) {
  return useMemo(() => {
    const poolNames = new Map<number, string>();
    const activePoolIds = new Set<number>();
    for (const pool of distinguishPools([...pools])) {
      if (!poolNames.has(pool.id)) poolNames.set(pool.id, pool.name);
      if (pool.status === "ACTIVE") activePoolIds.add(pool.id);
    }
    return { poolNames, activePoolIds };
  }, [pools]);
}
