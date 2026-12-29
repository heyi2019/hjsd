import { detailOptions, matchesDetail, useDetailCache } from "@/business/shared/order_detail/useDetailCache";
import { useDetailRequests } from "@/business/shared/order_detail/useDetailRequests";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import { normalizeError } from "@/shared/api/client";
import { mergeInventoryAccount, type InventoryOrderRow } from "../types";
import { useKeyedLatestRequest } from "@/shared/hooks/useLatestRequest";
import { assertExecutionAccount } from "@/business/shared/order_detail/execution-account";
import { useInventoryExpansion } from "./useInventoryExpansion";

function withoutLoading(current: Record<number, boolean>, id: number) {
  if (!current[id]) return current;
  const next = { ...current };
  delete next[id];
  return next;
}

export type ActionExecution = {
  detail: AccountExecutionDetail;
  isCurrent: () => boolean;
};

export type ActionExecutionOptions = { fresh: true; imagePreviews?: boolean };

export function useExecutionCache({ setRows, setError, markLocallyRemoved }: {
  setRows: Dispatch<SetStateAction<InventoryOrderRow[]>>;
  setError: Dispatch<SetStateAction<{ message: string; code?: string } | null>>;
  markLocallyRemoved: (id: number) => void;
}) {
  const [executionDetails, setExecutionDetails] = useState<Record<number, AccountExecutionDetail>>({});
  const [executionLoading, setExecutionLoading] = useState<Record<number, boolean>>({});
  const {
    details: orderExecutionDetails, setDetails: setOrderExecutionDetails,
    loading: orderExecutionLoading, setLoading: setOrderExecutionLoading,
    versions: orderVersions, orderAccountIds, clearLoading, forget, applySaved, clearAccount,
  } = useDetailRequests();
  const { expandedOrderIds, expandTo, removeExpandedAccount } = useInventoryExpansion();
  const accountVersions = useKeyedLatestRequest<number>();
  const accountLoadingTokens = useRef<Record<number, symbol>>({});
  const orderLoadingTokens = useRef<Record<number, symbol>>({});
  const accountLoadingByOrder = useRef<Record<number, number>>({});
  const { touch: touchAccount, evict, forget: forgetAccount } = useDetailCache();

  useEffect(() => {
    const protectedIds = new Set(expandedOrderIds.map(key => Number(String(key).split(":").pop())));
    for (const id of Object.keys(accountLoadingTokens.current)) protectedIds.add(Number(id));
    for (const id of Object.keys(orderLoadingTokens.current)) protectedIds.add(orderAccountIds.current[Number(id)]);
    const evicted = evict(executionDetails, protectedIds);
    if (!evicted.size) return;
    for (const id of evicted) accountVersions.forget(id);
    for (const [orderId, accountId] of Object.entries(orderAccountIds.current)) {
      if (!evicted.has(accountId)) continue;
      const id = Number(orderId);
      forget(id);
    }
    setExecutionDetails(current => Object.fromEntries(Object.entries(current).filter(([id]) => !evicted.has(Number(id)))));
    setOrderExecutionDetails(current => Object.fromEntries(Object.entries(current).filter(([, detail]) => !evicted.has(detail.account.id))));
  }, [executionDetails, executionLoading, expandedOrderIds, orderExecutionLoading, accountVersions, orderVersions]);

  const startOrderRequest = (orderId: number) => {
    const previousAccount = accountLoadingByOrder.current[orderId];
    if (previousAccount !== undefined) {
      delete accountLoadingByOrder.current[orderId];
      delete accountLoadingTokens.current[previousAccount];
      setExecutionLoading(current => withoutLoading(current, previousAccount));
    }
    if (orderLoadingTokens.current[orderId]) {
      delete orderLoadingTokens.current[orderId];
      clearLoading(orderId);
    }
    return orderVersions.start(orderId);
  };
  function bindOrder(orderId: number, accountId: number) {
    const previous = orderAccountIds.current[orderId] ?? orderExecutionDetails[orderId]?.account.id;
    const changed = previous !== undefined && previous !== accountId;
    if (changed) {
      dropOrderExecutionCache(orderId);
      dropExecutionCache(previous);
    }
    orderAccountIds.current[orderId] = accountId;
    return changed;
  }

  async function loadExecution(row: Account, force = false) {
    if (row.source_order_id == null) {
      setError({ message: "当前账号没有绑定来源订单，无法读取详情" });
      return;
    }
    const orderId = row.source_order_id;
    const changed = bindOrder(orderId, row.id);
    if (!force && !changed && (executionDetails[row.id] || executionLoading[row.id])) { touchAccount(row.id); return; }
    const version = startOrderRequest(orderId);
    const accountVersion = accountVersions.current(row.id);
    const token = Symbol();
    accountLoadingTokens.current[row.id] = token;
    accountLoadingByOrder.current[orderId] = row.id;
    setExecutionLoading((current) => ({ ...current, [row.id]: true }));
    try {
      const detail = await ordersApi.executionDetail(orderId, detailOptions(false, force));
      if (!orderVersions.isCurrent(orderId, version) || !accountVersions.isCurrent(row.id, accountVersion)) return;
      assertExecutionAccount(detail, row.id, "库存");
      touchAccount(row.id);
      setExecutionDetails((current) => ({ ...current, [row.id]: detail }));
      setOrderExecutionDetails((current) => ({ ...current, [orderId]: detail }));
    } catch (err) {
      if (orderVersions.isCurrent(orderId, version) && accountVersions.isCurrent(row.id, accountVersion)) setError(normalizeError(err));
    } finally {
      if (accountLoadingTokens.current[row.id] === token) {
        delete accountLoadingTokens.current[row.id];
        delete accountLoadingByOrder.current[orderId];
        setExecutionLoading(current => withoutLoading(current, row.id));
      }
    }
  }
  async function loadOrderExecution(orderId: number, accountId: number, force = false): Promise<AccountExecutionDetail | null> {
    const changed = bindOrder(orderId, accountId);
    if (!force && !changed) {
      if (matchesDetail(orderExecutionDetails[orderId], accountId)) {
        touchAccount(accountId);
        return orderExecutionDetails[orderId];
      }
      if (orderLoadingTokens.current[orderId]) return null;
    }
    const version = startOrderRequest(orderId);
    const accountVersion = accountVersions.current(accountId);
    const token = Symbol();
    orderLoadingTokens.current[orderId] = token;
    setOrderExecutionLoading((current) => ({ ...current, [orderId]: true }));
    try {
      const detail = await ordersApi.executionDetail(orderId, detailOptions(false, force));
      if (!orderVersions.isCurrent(orderId, version) || !accountVersions.isCurrent(accountId, accountVersion)) return null;
      assertExecutionAccount(detail, accountId, "库存");
      touchAccount(accountId);
      orderAccountIds.current[orderId] = detail.account.id;
      setOrderExecutionDetails((current) => ({ ...current, [orderId]: detail }));
      setExecutionDetails((current) => ({ ...current, [detail.account.id]: detail }));
      return detail;
    } catch (err) {
      if (orderVersions.isCurrent(orderId, version) && accountVersions.isCurrent(accountId, accountVersion)) setError(normalizeError(err));
      return null;
    } finally {
      if (orderLoadingTokens.current[orderId] === token) {
        delete orderLoadingTokens.current[orderId];
        clearLoading(orderId);
      }
    }
  }

  /** 动作弹窗读取最新订单；刷新抢先完成时重读，避免旧快照回写或用于交易。 */
  async function loadActionExecution(row: Account, isActive: () => boolean, options?: ActionExecutionOptions): Promise<ActionExecution | null> {
    const orderId = row.source_order_id;
    if (orderId == null) return null;
    while (isActive()) {
      bindOrder(orderId, row.id);
      const version = startOrderRequest(orderId);
      const accountVersion = accountVersions.current(row.id);
      const isCurrent = () => isActive()
        && orderVersions.isCurrent(orderId, version)
        && accountVersions.isCurrent(row.id, accountVersion);
      const token = Symbol();
      orderLoadingTokens.current[orderId] = token;
      setOrderExecutionLoading((current) => ({ ...current, [orderId]: true }));
      try {
        const detail = options ? await ordersApi.executionDetail(orderId, options) : await ordersApi.executionDetail(orderId);
        if (!isActive() || orderAccountIds.current[orderId] !== row.id) return null;
        if (!isCurrent()) continue;
        assertExecutionAccount(detail, row.id, "库存");
        touchAccount(row.id);
        setExecutionDetails((current) => isCurrent() ? { ...current, [row.id]: detail } : current);
        setOrderExecutionDetails((current) => isCurrent() ? { ...current, [orderId]: detail } : current);
        return { detail, isCurrent };
      } catch (err) {
        if (!isActive() || orderAccountIds.current[orderId] !== row.id) return null;
        if (!isCurrent()) continue;
        throw err;
      } finally {
        if (orderLoadingTokens.current[orderId] === token) {
          delete orderLoadingTokens.current[orderId];
          clearLoading(orderId);
        }
      }
    }
    return null;
  }

  /** 编辑入口同时需要账号详情与当前订单详情，两者是同一份订单执行快照。 */
  async function loadEditorExecution(row: Account, orderId: number): Promise<AccountExecutionDetail | null> {
    const changed = bindOrder(orderId, row.id);
    const cached = executionDetails[row.id] ?? orderExecutionDetails[orderId];
    if (!changed && matchesDetail(cached, row.id, true)) {
      touchAccount(row.id);
      setExecutionDetails((current) => current[row.id] ? current : { ...current, [row.id]: cached });
      setOrderExecutionDetails((current) => current[orderId] ? current : { ...current, [orderId]: cached });
      return cached;
    }
    const version = startOrderRequest(orderId);
    const accountVersion = accountVersions.current(row.id);
    const token = Symbol();
    accountLoadingTokens.current[row.id] = token;
    accountLoadingByOrder.current[orderId] = row.id;
    orderLoadingTokens.current[orderId] = token;
    setExecutionLoading((current) => ({ ...current, [row.id]: true }));
    setOrderExecutionLoading((current) => ({ ...current, [orderId]: true }));
    try {
      const detail = await ordersApi.executionDetail(orderId, detailOptions(true));
      if (!orderVersions.isCurrent(orderId, version) || !accountVersions.isCurrent(row.id, accountVersion)) return null;
      assertExecutionAccount(detail, row.id, "库存");
      touchAccount(row.id);
      setExecutionDetails((current) => ({ ...current, [row.id]: detail }));
      setOrderExecutionDetails((current) => ({ ...current, [orderId]: detail }));
      return detail;
    } catch (err) {
      if (orderVersions.isCurrent(orderId, version) && accountVersions.isCurrent(row.id, accountVersion)) setError(normalizeError(err));
      return null;
    } finally {
      if (accountLoadingTokens.current[row.id] === token) {
        delete accountLoadingTokens.current[row.id];
        delete accountLoadingByOrder.current[orderId];
        setExecutionLoading(current => withoutLoading(current, row.id));
      }
      if (orderLoadingTokens.current[orderId] === token) {
        delete orderLoadingTokens.current[orderId];
        clearLoading(orderId);
      }
    }
  }
  /** 只丢弃详情缓存：用于账号已离开在库列表（售出/下架）的场景，重拉已无展示方，纯属浪费请求。 */
  function dropExecutionCache(accountId: number) {
    forgetAccount(accountId);
    accountVersions.invalidate(accountId);
    delete accountLoadingTokens.current[accountId];
    setExecutionLoading(current => withoutLoading(current, accountId));
    setExecutionDetails((current) => {
      if (!(accountId in current)) return current;
      const next = { ...current };
      delete next[accountId];
      return next;
    });
  }
  function dropOrderExecutionCache(orderId: number) {
    startOrderRequest(orderId);
    delete orderLoadingTokens.current[orderId];
    clearLoading(orderId);
    setOrderExecutionDetails((current) => {
      if (!(orderId in current)) return current;
      const next = { ...current };
      delete next[orderId];
      return next;
    });
  }
  /** 保存成功后同步账号、订单和列表快照，令旧请求失效。 */
  function applySavedDetail(accountId: number, detail: AccountExecutionDetail) {
    dropExecutionCache(accountId);
    touchAccount(accountId);
    applySaved(accountId, detail, dropOrderExecutionCache, true);
    setExecutionDetails((current) => ({ ...current, [accountId]: detail }));
    setRows((current) => current.map((row) => row.account.id === accountId ? mergeInventoryAccount(row, detail.account) : row));
  }

  /** 保存后重读失败时清理该账号全部详情，避免展示过期快照。 */
  function clearAccountDetails(accountId: number, orderId: number) {
    dropExecutionCache(accountId);
    dropOrderExecutionCache(orderId);
    clearAccount(accountId);
  }

  /** 售出成功后先从当前视图移除，避免库存列表在异步重拉期间继续展示已售账号。 */
  function removeFromInventory(accountId: number) {
    markLocallyRemoved(accountId);
    dropExecutionCache(accountId);
    Object.entries(orderAccountIds.current).forEach(([orderId, linkedAccountId]) => {
      if (linkedAccountId === accountId) dropOrderExecutionCache(Number(orderId));
    });
    setRows((current) => current.filter((row) => row.account.id !== accountId));
    removeExpandedAccount(accountId);
  }
  /** 写操作后让详情缓存失效并立即重拉，避免展开区停在写之前的快照。
   *  必须 force：此时 useState 尚未提交，闭包里的 executionDetails 仍是旧值，不加 force 会被命中缓存直接 return。 */
  function refreshExecution(row: Account, orderId = row.source_order_id) {
    if (orderId != null) bindOrder(orderId, row.id);
    dropExecutionCache(row.id);
    if (orderId != null) {
      dropOrderExecutionCache(orderId);
      void loadOrderExecution(orderId, row.id, true);
    } else {
      void loadExecution(row, true);
    }
  }

  return {
    expandedOrderIds,
    loadExecution,
    executionDetails,
    setExecutionDetails,
    executionLoading,
    orderExecutionDetails,
    orderExecutionLoading,
    loadOrderExecution,
    loadActionExecution,
    loadEditorExecution,
    dropExecutionCache,
    applySavedDetail,
    clearAccountDetails,
    removeFromInventory,
    refreshExecution,
    expandTo,
  };
}
