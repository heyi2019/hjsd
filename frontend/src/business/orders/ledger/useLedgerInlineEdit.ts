import { useEffect, useMemo, useRef, useState } from "react";
import { ordersApi } from "../../../shared/api/orders-api/orders";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Order } from "../../../shared/api/types/orders";
import { normalizeError } from "../../../shared/api/client";
import { appMessage } from "../../../shared/ui/appFeedback";
import { useOrderDetailEditor } from "../../shared/order_detail/editing/use-order-detail-editor";
import { useKeyedLatestRequest, useLatestRequest } from "../../../shared/hooks/useLatestRequest";
import type { LatestRequest } from "../../../shared/hooks/useLatestRequest";
import { assertExecutionAccount } from "../../shared/order_detail/execution-account";

/**
 * 台账表格的展开详情缓存与账号内联编辑枢纽。
 * 订单与库存必须已有明确绑定，编辑器不负责补建库存档案。
 */
export function useLedgerInlineEdit(params: { onDetailSaved?: (detail: AccountExecutionDetail) => void; onRefreshFailed?: () => void; actionRequest?: LatestRequest } = {}) {
  const [expandedOrderIds, setExpandedOrderIds] = useState<string[]>([]);
  const [ledgerOrderDetails, setLedgerOrderDetails] = useState<Record<number, AccountExecutionDetail>>({});
  const [ledgerOrderDetailLoading, setLedgerOrderDetailLoading] = useState<Record<number, boolean>>({});
  const detailsRef = useRef(ledgerOrderDetails);
  const expandedRef = useRef(expandedOrderIds);
  detailsRef.current = ledgerOrderDetails;
  expandedRef.current = expandedOrderIds;
  const detailRequestsRef = useRef<Partial<Record<number, Promise<AccountExecutionDetail | null>>>>({});
  const orderAccountIds = useRef<Partial<Record<number, number>>>({});
  const recentlyRead = useRef(new Set<number>());
  const markRead = (id: number) => {
    recentlyRead.current.delete(id);
    recentlyRead.current.add(id);
  };
  const clearLoading = (id: number) => setLedgerOrderDetailLoading(current => {
    if (!current[id]) return current;
    const next = { ...current };
    delete next[id];
    return next;
  });
  const detailVersions = useKeyedLatestRequest<number>();
  const editIntent = useLatestRequest();
  const invalidateDetailRequest = (orderId: number) => {
    detailVersions.invalidate(orderId);
    delete detailRequestsRef.current[orderId];
    clearLoading(orderId);
  };
  const loadLedgerDetail = async (order: Pick<Order, "id" | "account_id">, force = false) => {
    if (order.account_id == null) return;
    await loadLedgerOrderDetail(order.id, order.account_id, force);
  };
  const loadLedgerOrderDetail = async (orderId: number, accountId: number, force = false, full = false): Promise<AccountExecutionDetail | null> => {
    if (orderAccountIds.current[orderId] !== undefined && orderAccountIds.current[orderId] !== accountId) {
      invalidateDetailRequest(orderId);
      setLedgerOrderDetails((current) => {
        const next = { ...current };
        delete next[orderId];
        return next;
      });
    }
    orderAccountIds.current[orderId] = accountId;
    if (!force && ledgerOrderDetails[orderId]?.account.id === accountId) {
      markRead(orderId);
      return ledgerOrderDetails[orderId];
    }
    if (!force && detailRequestsRef.current[orderId]) return detailRequestsRef.current[orderId];
    const version = detailVersions.start(orderId);
    setLedgerOrderDetailLoading((current) => ({ ...current, [orderId]: true }));
    const request = ordersApi.executionDetail(orderId, full ? { fresh: true } : { imagePreviews: true, ...(force ? { fresh: true } : {}) })
      .then(async (detail) => {
        if (!detailVersions.isCurrent(orderId, version)) return null;
        assertExecutionAccount(detail, accountId, "订单");
        markRead(orderId);
        setLedgerOrderDetails((current) => ({ ...current, [orderId]: detail }));
        void orderDetailEditor.ensureEmployees();
        return detail;
      })
      .catch((error) => {
        if (detailVersions.isCurrent(orderId, version)) {
          if (force) {
            setLedgerOrderDetails((current) => {
              const next = { ...current };
              delete next[orderId];
              return next;
            });
            setExpandedOrderIds((current) => current.filter((id) => id !== String(orderId)));
          }
          appMessage.error(normalizeError(error).message);
        }
        return null;
      })
      .finally(() => {
        if (!detailVersions.isCurrent(orderId, version)) return;
        delete detailRequestsRef.current[orderId];
        clearLoading(orderId);
      });
    detailRequestsRef.current[orderId] = request;
    return request;
  };
  const refreshCachedLedgerDetail = async (orderId: number, accountId?: number) => {
    const details = detailsRef.current;
    const relatedAccountId = accountId ?? details[orderId]?.account.id;
    const ids = new Set([orderId]);
    if (relatedAccountId != null) {
      Object.entries(details).forEach(([id, detail]) => {
        if (detail.account.id === relatedAccountId) ids.add(Number(id));
      });
    }
    await Promise.all([...ids].filter((id) =>
      details[id] || expandedRef.current.includes(String(id)) || detailRequestsRef.current[id]
    ).map((id) => {
      const expectedAccountId = details[id]?.account.id ?? orderAccountIds.current[id] ?? accountId;
      return expectedAccountId === undefined ? undefined : loadLedgerOrderDetail(id, expectedAccountId, true);
    }));
  };
  const orderDetailEditor = useOrderDetailEditor({
    getExecutionDetail: (id) => Object.values(ledgerOrderDetails).find((detail) => detail.account.id === id),
    onSaved: (id, detail) => {
      detail.orders.forEach((order) => invalidateDetailRequest(order.order_id));
      setLedgerOrderDetails((current) => Object.fromEntries(
        Object.entries(current).map(([orderId, cached]) => cached.account.id === id ? [orderId, detail] : [orderId, cached]),
      ));
      params.onDetailSaved?.(detail);
    },
    onRefreshFailed: (accountId, orderId) => {
      invalidateDetailRequest(orderId);
      setLedgerOrderDetails((current) => Object.fromEntries(
        Object.entries(current).filter(([, cached]) => cached.account.id !== accountId),
      ));
      setExpandedOrderIds([]);
      params.onRefreshFailed?.();
    },
  });

  const editingOrder = useRef<{ id: number; intent: number }>();
  useEffect(() => {
    const keys = Object.keys(ledgerOrderDetails).map(Number);
    if (keys.length <= 32) return;
    const protectedIds = new Set(expandedOrderIds.map(Number));
    if (editingOrder.current != null) protectedIds.add(editingOrder.current.id);
    const evicted = new Set<number>();
    for (const id of recentlyRead.current) {
      if (keys.length - evicted.size <= 32) break;
      if (ledgerOrderDetails[id] && !protectedIds.has(id) && !detailRequestsRef.current[id]
          && ledgerOrderDetails[id].account.id !== orderDetailEditor.inlineEditId) evicted.add(id);
    }
    if (!evicted.size) return;
    for (const id of evicted) {
      recentlyRead.current.delete(id);
      delete orderAccountIds.current[id];
      detailVersions.forget(id);
    }
    setLedgerOrderDetails(current => Object.fromEntries(Object.entries(current).filter(([id]) => !evicted.has(Number(id)))));
  }, [ledgerOrderDetails, expandedOrderIds, orderDetailEditor.inlineEditId, detailVersions]);

  const openLedgerEditor = async (order: Order) => {
    let edit: { id: number; intent: number } | undefined;
    try {
      const accountId = order.account_id;
      if (accountId == null) {
        appMessage.warning("该订单未关联库存账号，无法编辑账号资料");
        return;
      }
      if (orderDetailEditor.isSaving()) {
        appMessage.warning("当前订单正在保存，请稍候");
        return;
      }
      const action = params.actionRequest?.start();
      const isCurrentAction = () => action === undefined || Boolean(params.actionRequest?.isCurrent(action));
      const intent = editIntent.start();
      edit = { id: order.id, intent };
      editingOrder.current = edit;
      orderDetailEditor.cancelPendingOpen();
      let detail = await loadLedgerOrderDetail(order.id, accountId, false, !ledgerOrderDetails[order.id] && !detailRequestsRef.current[order.id]);
      if (detail?.image_previews && editIntent.isCurrent(intent) && isCurrentAction()) {
        while (editIntent.isCurrent(intent) && isCurrentAction()) {
          invalidateDetailRequest(order.id);
          const version = detailVersions.current(order.id);
          try {
            const fullDetail = await ordersApi.executionDetail(order.id, { fresh: true });
            if (!editIntent.isCurrent(intent) || !isCurrentAction()) return;
            if (!detailVersions.isCurrent(order.id, version)) continue;
            assertExecutionAccount(fullDetail, accountId, "订单");
            detail = fullDetail;
            markRead(order.id);
            setLedgerOrderDetails((current) => ({ ...current, [order.id]: fullDetail }));
            break;
          } catch (error) {
            if (!editIntent.isCurrent(intent) || !isCurrentAction()) return;
            if (!detailVersions.isCurrent(order.id, version)) continue;
            throw error;
          }
        }
      }
      if (!detail || !editIntent.isCurrent(intent) || !isCurrentAction()) return;
      const opened = await orderDetailEditor.openEditor(detail.account, isCurrentAction);
      if (opened && editIntent.isCurrent(intent) && isCurrentAction()) setExpandedOrderIds([String(order.id)]);
    } catch (error) {
      appMessage.error(normalizeError(error).message);
    } finally {
      if (editingOrder.current === edit) editingOrder.current = undefined;
    }
  };

  const ledgerDetails = useMemo(
    () => Object.fromEntries(Object.values(ledgerOrderDetails).map((detail) => [detail.account.id, detail])),
    [ledgerOrderDetails],
  );

  const handleLedgerExpand = (expanded: boolean, record: Order) => {
    if (orderDetailEditor.isSaving()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return;
    }
    params.actionRequest?.invalidate();
    editIntent.invalidate();
    orderDetailEditor.cancelPendingOpen();
    // 手风琴：一次只展开一行，避免多行展开同时挂载多份详情导致 DOM 与页面长度翻倍。
    setExpandedOrderIds(expanded ? [String(record.id)] : []);
    if (expanded && record.account_id != null) void loadLedgerOrderDetail(record.id, record.account_id);
  };

  const cancelInlineEdit = () => {
    if (!orderDetailEditor.isSaving()) editIntent.invalidate();
    orderDetailEditor.cancelInlineEdit();
  };

  const leaveH5Detail = () => {
    params.actionRequest?.invalidate();
    if (!orderDetailEditor.isSaving()) {
      cancelInlineEdit();
      setExpandedOrderIds([]);
    }
  };

  const saveInline = async () => {
    if (orderDetailEditor.isSaving()) return;
    editIntent.invalidate();
    orderDetailEditor.cancelPendingOpen();
    await orderDetailEditor.saveInline();
  };

  // orderDetailEditor 还持有 openEditor（仅本 hook 内部使用），对外只暴露原契约中的 12 个键。
  return {
    expandedOrderIds,
    setExpandedOrderIds,
    ledgerDetails,
    loadLedgerDetail,
    ledgerOrderDetails,
    ledgerOrderDetailLoading,
    refreshCachedLedgerDetail,
    openLedgerEditor,
    handleLedgerExpand,
    leaveH5Detail,
    cancelInlineEdit,
    editingAccount: orderDetailEditor.editingAccount,
    employees: orderDetailEditor.employees,
    ensureEmployees: orderDetailEditor.ensureEmployees,
    pools: orderDetailEditor.pools,
    employeeError: orderDetailEditor.employeeError,
    poolError: orderDetailEditor.poolError,
    retryEmployees: orderDetailEditor.retryEmployees,
    retryPools: orderDetailEditor.retryPools,
    eventDrafts: orderDetailEditor.eventDrafts,
    operationDrafts: orderDetailEditor.operationDrafts,
    inlineEditId: orderDetailEditor.inlineEditId,
    invEditExtraForm: orderDetailEditor.invEditExtraForm,
    saveInline,
    savingAccount: orderDetailEditor.savingAccount,
    saveError: orderDetailEditor.saveError,
    updateEventDraft: orderDetailEditor.updateEventDraft,
    updateOperationDraft: orderDetailEditor.updateOperationDraft,
    addOperationDraft: orderDetailEditor.addOperationDraft,
    removeOperationDraft: orderDetailEditor.removeOperationDraft,
    updateEditingAccount: orderDetailEditor.updateEditingAccount,
    orderDrafts: orderDetailEditor.orderDrafts,
    updateOrderDraft: orderDetailEditor.updateOrderDraft,
    partyDrafts: orderDetailEditor.partyDrafts,
    updatePartyDraft: orderDetailEditor.updatePartyDraft,
  };
}
