import { useMemo } from "react";
import type { Pool } from "../../shared/api/types/finance";

/** 只为总览、划转选择和预览区分同名账户，表单提交仍按原账户 id。 */
export function useOverviewPools(pools: Pool[]) {
  return useMemo(() => {
    const counts = new Map<string, number>();
    let active = 0;
    for (const pool of pools) {
      const name = pool.name.trim();
      counts.set(name, (counts.get(name) ?? 0) + 1);
      if (pool.status === "ACTIVE") active++;
    }
    return {
      rows: counts.size === pools.length ? pools : pools.map(pool =>
        counts.get(pool.name.trim()) === 1 ? pool : { ...pool, name: `${pool.name}（${pool.code}）` }),
      canTransferBetweenPools: active >= 2,
    };
  }, [pools]);
}
