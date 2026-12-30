import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { detailOptions, matchesDetail, useDetailCache } from "@/business/shared/order_detail/useDetailCache";
import { useDetailRequests } from "@/business/shared/order_detail/useDetailRequests";
import { useEffect, useMemo, useRef, useState } from "react";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Order } from "@/shared/api/types/orders";
import { normalizeError } from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";
import { useOrderDetailEditor } from "@/business/shared/order_detail/editing/use-order-detail-editor";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import type { LatestRequest } from "@/shared/hooks/useLatestRequest";
import { assertExecutionAccount } from "@/business/shared/order_detail/execution-account";

/**
 * 台账表格的展开详情缓存与账号内联编辑枢纽。
 * 订单与库存必须已有明确绑定，编辑器不负责补建库存档案。
 */
export function useLedgerInlineEdit(params: { deferEmployees?: boolean; onDetailSaved?: (detail: AccountExecutionDetail) => void; onRefreshFailed?: () => void; actionRequest?: LatestRequest } = {}) {
  const [expandedOrderIds, setExpandedOrderIds] = useState<string[]>([]);
  const {
    details: ledgerOrderDetails, setDetails: setLedgerOrderDetails,
    loading: ledgerOrderDetailLoading, setLoading: setLedgerOrderDetailLoading,
    versions: detailVersions, orderAccountIds, clearLoading, invalidate, forget, applySaved, clearAccount,
  } = useDetailRequests();
  const detailsRef = useRef(ledgerOrderDetails);
  const expandedRef = useRef(expandedOrderIds);
  detailsRef.current = ledgerOrderDetails;
  expandedRef.current = expandedOrderIds;
  const detailRequestsRef = useRef<Partial<Record<number, Promise<AccountExecutionDetail | null>>>>({});
  const { touch: markRead, evict } = useDetailCache();
  const editIntent = useLatestRequest();
  const invalidateDetailRequest = (orderId: number) => {
    invalidate(orderId);
    delete detailRequestsRef.current[orderId];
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
    if (!force && matchesDetail(ledgerOrderDetails[orderId], accountId, full)) {
      markRead(orderId);
      return ledgerOrderDetails[orderId];
    }
    if (!force && detailRequestsRef.current[orderId]) return detailRequestsRef.current[orderId];
    const version = detailVersions.start(orderId);
    setLedgerOrderDetailLoading((current) => ({ ...current, [orderId]: true }));
    const request = ordersApi.executionDetail(orderId, detailOptions(full, force))
      .then(async (detail) => {
        if (!detailVersions.isCurrent(orderId, version)) return null;
        assertExecutionAccount(detail, accountId, "订单");
        markRead(orderId);
        setLedgerOrderDetails((current) => ({ ...current, [orderId]: detail }));
        if (!params.deferEmployees) void orderDetailEditor.ensureEmployees();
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
      applySaved(id, detail, invalidateDetailRequest);
      params.onDetailSaved?.(detail);
    },
    onRefreshFailed: (accountId, orderId) => {
      invalidateDetailRequest(orderId);
      clearAccount(accountId);
      setExpandedOrderIds([]);
      params.onRefreshFailed?.();
    },
  });

  const editingOrder = useRef<{ id: number; intent: number }>();
  useEffect(() => {
    const protectedIds = new Set(expandedOrderIds.map(Number));
    if (editingOrder.current != null) protectedIds.add(editingOrder.current.id);
    for (const id of Object.keys(detailRequestsRef.current)) protectedIds.add(Number(id));
    if (orderDetailEditor.inlineEditId != null) {
      for (const [id, detail] of Object.entries(ledgerOrderDetails)) {
        if (detail.account.id === orderDetailEditor.inlineEditId) protectedIds.add(Number(id));
      }
    }
    const evicted = evict(ledgerOrderDetails, protectedIds);
    if (!evicted.size) return;
    for (const id of evicted) forget(id);
    setLedgerOrderDetails(current => Object.fromEntries(Object.entries(current).filter(([id]) => !evicted.has(Number(id)))));
  }, [ledgerOrderDetails, ledgerOrderDetailLoading, expandedOrderIds, orderDetailEditor.inlineEditId, detailVersions]);

  const openLedgerEditor = async (order: Pick<Order, "id" | "account_id">) => {
    let action: number | undefined;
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
      action = params.actionRequest?.start();
      const isCurrentAction = () => action === undefined || Boolean(params.actionRequest?.isCurrent(action));
      const intent = editIntent.start();
      edit = { id: order.id, intent };
      editingOrder.current = edit;
      orderDetailEditor.cancelPendingOpen();
      const prepared = orderDetailEditor.prepareEditor();
      let detail = await loadLedgerOrderDetail(order.id, accountId, false, !ledgerOrderDetails[order.id] && !detailRequestsRef.current[order.id]);
      if (detail && !matchesDetail(detail, accountId, true)) {
        while (editIntent.isCurrent(intent) && isCurrentAction()) {
          if (orderAccountIds.current[order.id] !== accountId) return;
          invalidateDetailRequest(order.id);
          const version = detailVersions.current(order.id);
          try {
            const fullDetail = await ordersApi.executionDetail(order.id, detailOptions(true));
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
      const opened = await orderDetailEditor.openEditor(detail.account, isCurrentAction, prepared);
      if (opened && editIntent.isCurrent(intent) && isCurrentAction()) setExpandedOrderIds([String(order.id)]);
    } catch (error) {
      if (action === undefined || params.actionRequest?.isCurrent(action)) appMessage.error(normalizeError(error).message);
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
    if (expanded && record.account_id != null) {
      // 展开行要等执行详情才能挂载。先并行加载组件，避免弱网多等一轮往返。
      void loadLedgerOrderDetail(record.id, record.account_id);
      void preloadLedgerDetail();
    }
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
