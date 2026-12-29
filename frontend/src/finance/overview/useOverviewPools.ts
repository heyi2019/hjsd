import { useMemo } from "react";
import type { Pool } from "../../shared/api/types/finance";

import { activePoolList } from "../../shared/lib/referenceOptions";
import { distinguishPools } from "../shared/poolOptions";

export function useOverviewPools(pools: Pool[]) {
  return useMemo(() => ({
    rows: distinguishPools(pools),
    canTransferBetweenPools: activePoolList(pools).length >= 2,
  }), [pools]);
}
