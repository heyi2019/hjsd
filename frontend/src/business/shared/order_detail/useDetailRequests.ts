import { useRef, useState } from "react";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { useKeyedLatestRequest } from "@/shared/hooks/useLatestRequest";

/** 每个页面独立持有订单快照。预览与原图的复用条件由调用入口判断。 */
export function useDetailRequests() {
  const [details, setDetails] = useState<Record<number, AccountExecutionDetail>>({});
  const [loading, setLoading] = useState<Record<number, boolean>>({});
  const orderAccountIds = useRef<Record<number, number>>({});
  const versions = useKeyedLatestRequest<number>();
  const clearLoading = (id: number) => setLoading(current => {
    if (!current[id]) return current;
    const next = { ...current };
    delete next[id];
    return next;
  });
  function invalidate(id: number) {
    versions.invalidate(id);
    clearLoading(id);
  }
  function forget(id: number) {
    delete orderAccountIds.current[id];
    versions.forget(id);
  }
  function applySaved(accountId: number, detail: AccountExecutionDetail,
    invalidateOrder: (id: number) => void, includeNewOrders = false) {
    for (const order of detail.orders) invalidateOrder(order.order_id);
    setDetails(current => {
      const next = { ...current };
      for (const [id, cached] of Object.entries(current)) {
        if (cached.account.id === accountId) next[Number(id)] = detail;
      }
      if (includeNewOrders) {
        for (const order of detail.orders) next[order.order_id] = detail;
      }
      return next;
    });
  }
  function clearAccount(accountId: number) {
    setDetails(current => Object.fromEntries(
      Object.entries(current).filter(([, cached]) => cached.account.id !== accountId),
    ));
  }
  return { details, setDetails, loading, setLoading, versions, orderAccountIds,
    clearLoading, invalidate, forget, applySaved, clearAccount };
}
