import { useRef } from "react";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";

const DETAIL_LIMIT = 32;

/** 台账按订单、库存按账号独立计数，展开、编辑和在途记录由各入口保护。 */
export function useDetailCache() {
  const recency = useRef(new Set<number>());

  function touch(id: number) {
    recency.current.delete(id);
    recency.current.add(id);
  }

  function evict(details: Record<number, AccountExecutionDetail>, protectedIds: Set<number>) {
    const recent = recency.current;
    for (const id of recent) if (!details[id]) recent.delete(id);
    const keys = Object.keys(details).map(Number);
    const evicted = new Set<number>();
    if (keys.length <= DETAIL_LIMIT) return evicted;
    // 保存动作可能直接补入未访问的快照，优先回收这些记录。
    const unread = keys.filter(id => !recent.has(id));
    for (const id of [...unread, ...recent]) {
      if (keys.length - evicted.size <= DETAIL_LIMIT) break;
      if (protectedIds.has(id)) continue;
      recent.delete(id);
      evicted.add(id);
    }
    return evicted;
  }

  return { touch, evict, forget: (id: number) => recency.current.delete(id) };
}

export function matchesDetail(detail: AccountExecutionDetail | undefined, accountId: number, full = false) {
  return detail?.account.id === accountId && (!full || !detail.image_previews);
}

export function detailOptions(full: boolean, force = false) {
  return full ? { fresh: true } : { imagePreviews: true, ...(force ? { fresh: true } : {}) };
}
