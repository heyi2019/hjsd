import { stocksApi } from "../api/stocks.api";
import { gameTypesApi } from "../api/misc.api";
import { prefetchListFirstPage } from "./listFirstPage";

let pending: { task: Promise<void>; current: () => boolean } | undefined;

/** 工作台和库存入口共用标准首页，同一会话合并在途预取。 */
export function prefetchBusinessData(isCurrent: () => boolean, anticipate = false): Promise<void> {
  if (!isCurrent()) return Promise.resolve();
  if (pending?.current()) return pending.task;
  const ledger = prefetchListFirstPage("INVENTORY", isCurrent, anticipate, (limit, sort_desc) =>
    stocksApi.inventoryLedger({ sort_desc, limit, offset: 0 }));
  const games = Promise.resolve().then(() => {
    if (!isCurrent()) return;
    return gameTypesApi.list({ include_inactive: true });
  });
  const task = Promise.allSettled([ledger, games]).then(() => {
    if (pending?.task === task) pending = undefined;
  });
  pending = { task, current: isCurrent };
  return task;
}
