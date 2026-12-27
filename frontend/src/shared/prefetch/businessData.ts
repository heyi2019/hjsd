import { stocksApi } from "../api/stocks.api";
import { gameTypesApi } from "../api/misc.api";
import { readListDefaults } from "../lib/lists/listColumns";

let pending: { task: Promise<void>; current: () => boolean } | undefined;

/** 仅收到导航意图时预取标准库存首页，同一会话合并在途预取。 */
export function prefetchBusinessData(isCurrent: () => boolean): Promise<void> {
  if (!isCurrent()) return Promise.resolve();
  if (pending?.current()) return pending.task;
  // 只有台账依赖后台分页和排序。游戏资料与配置并行，避免两者一起挤占台账请求。
  const ledger = readListDefaults("INVENTORY").then(({ sortDesc, pageSize }) => {
    if (!isCurrent()) return;
    return stocksApi.inventoryLedger({ sort_desc: sortDesc, limit: pageSize, offset: 0 });
  });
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
