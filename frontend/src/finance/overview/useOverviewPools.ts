import { useMemo } from "react";
import type { Pool } from "../../shared/api/types/finance";

import { distinguishPools } from "../shared/poolOptions";

export function useOverviewPools(pools: Pool[]) {
  return useMemo(() => ({
    rows: distinguishPools(pools),
    canTransferBetweenPools: pools.filter(pool => pool.status === "ACTIVE").length >= 2,
  }), [pools]);
}
