/** 业务中心首屏数据预取：与 chunk 预取并行，消除「点击后才等数据」的串行段。
 *
 * 原理：这些请求走共享的 GET SWR 缓存（`shared/api/getCache.ts`），
 * 预取后命中缓存，进入页面时 `useInventoryList.load()` 立即拿到数据，
 * 不再阻塞于网络往返（TTL 3s 内命中新鲜值；30s 内命中 stale 先返回、后台重验）。
 */

import { stocksApi } from "../api/stocks.api";
import { gameTypesApi } from "../api/misc.api";

let prefetched = false;

/**
 * 预取业务中心（库存中心）首屏数据。
 *
 * 注意：`inventoryLedger` 的参数必须与 `useInventoryList` 首次 load 的默认
 * 筛选完全一致（`{ sort_desc: true, limit: 10, offset: 0 }`，其余筛选为
 * undefined），否则序列化出的缓存 key 不匹配，预取会落空（但不会出错）。
 */
export function prefetchBusinessData(): void {
  if (prefetched) return;
  prefetched = true;
  // 库存台账默认首页（首次进入库存中心的默认筛选 + 分页）。
  void stocksApi.inventoryLedger({ sort_desc: true, limit: 10, offset: 0 }).catch(() => undefined);
  // 游戏/渠道引用（筛选器下拉 + 表格名称展示），与 useGameReferences 同参。
  void gameTypesApi.list({ include_inactive: true }).catch(() => undefined);
}
