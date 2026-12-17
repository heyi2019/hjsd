import { stocksApi } from "../api/stocks.api";
import { gameTypesApi } from "../api/misc.api";
import { readListDefaults } from "../lib/listColumns";

let pending: { task: Promise<void>; current: () => boolean } | undefined;

/** 仅收到导航意图时预取标准库存首页，同一会话合并在途预取。 */
export function prefetchBusinessData(isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return Promise.resolve();
  if (pending?.current()) return pending.task;
  const task = readListDefaults("INVENTORY").then(async ({ sortDesc, pageSize }) => {
    if (!isCurrent()) return;
    await Promise.allSettled([
      stocksApi.inventoryLedger({ sort_desc: sortDesc, limit: pageSize, offset: 0 }),
      gameTypesApi.list({ include_inactive: true }),
    ]);
  }).finally(() => {
    if (pending?.task === task) pending = undefined;
  });
  pending = { task, current: isCurrent };
  return task;
}
