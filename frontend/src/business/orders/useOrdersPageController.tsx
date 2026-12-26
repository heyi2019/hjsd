import { useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useOrderEditorFocus } from "../shared/order_detail/editing/useOrderEditorFocus";
import type { Order } from "../../shared/api/types/orders";
import type { BusinessOrderType } from "../../shared/api/types/orders";
import { DEFAULT_BUSINESS_CENTER_TAB, type BusinessCenterEntryTab, type BusinessCenterTab } from "../businessCenter";
import { useLedgerList } from "./ledger/useLedgerList";
import type { InitialLedgerFilters } from "./ledger/useLedgerList";
import { useLedgerColumns } from "./ledger/useLedgerColumns";
import { useOrderCancellation } from "./actions/useOrderCancellation";
import { useOrderActionModals } from "./actions/useOrderActionModals";
import { useLedgerInlineEdit } from "./ledger/useLedgerInlineEdit";
import { mergeLedgerOrderWithDetail } from "./ledger/ledger-order-merge";
import { canViewOrderAllocation } from "@/shared/lib/inventoryPermissions";
import { useSession } from "../../shared/state/session";
import { useActionOpening } from "../shared/operations/useActionOpening";
import { notificationsApi } from "../../shared/api/notifications.api";
import { appMessage } from "../../shared/ui/appFeedback";

export function useOrdersPageController(params: {
  active?: boolean;
  initialTab?: BusinessCenterEntryTab;
  initialMine?: boolean;
  initialLedgerFilters?: InitialLedgerFilters;
  initialAllocationOrderId?: number;
  initialAllocationNotificationId?: number;
} = {}) {
  const { active = true, initialTab, initialMine = false, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId } = params;
  const { username, can, permissionsReady } = useSession();
  const canViewAllocation = permissionsReady && canViewOrderAllocation(can);

  const allowedTabs = (["inventory", "ledger", "collections"] as const).filter(key =>
    can({ inventory: "inventory.read", ledger: "order.read", collections: "installment.read" }[key]));
  const preferred = initialTab ?? DEFAULT_BUSINESS_CENTER_TAB;
  const normalizedInitialTab = allowedTabs.includes(preferred) ? preferred : allowedTabs[0];
  const [requestedTab, setActiveTab] = useState<BusinessCenterTab>(normalizedInitialTab);
  const activeTab = allowedTabs.includes(requestedTab) ? requestedTab : normalizedInitialTab;
  useEffect(() => {
    setActiveTab(normalizedInitialTab);
  }, [normalizedInitialTab]);

  // —— 列表域：加载 / 筛选 / 分页 / 排序 / 导出 / 选项词典 ——
  const list = useLedgerList({ active: active && activeTab === "ledger", initialMine, initialFilters: initialLedgerFilters });
  const { setOrders, load } = list;

  // —— 建单入口 / 当前选中订单（跨域共享枢纽） ——
  const [createType, setCreateType] = useState<BusinessOrderType | undefined>();
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  // 弹窗挂在页签外，离开台账时应让尚未完成的打开请求失效。
  const { request: actionRequest, track, feedback } = useActionOpening(active && activeTab === "ledger");

  // —— 表格详情 / 账号内联编辑枢纽 ——
  const inlineEdit = useLedgerInlineEdit({
    actionRequest,
    onDetailSaved: (detail) => {
      setOrders((current) => current.map((order) => order.account_id === detail.account.id
        ? mergeLedgerOrderWithDetail(order, detail)
        : order));
      void load();
    },
    onRefreshFailed: load,
  });
  const { loadLedgerDetail, openLedgerEditor, ensureEmployees } = inlineEdit;
  useEffect(() => {
    if (active && activeTab === "ledger" && ["order.create", "report.read", "order.event.post", "finance.order.event.post", "inventory.sale"].some(code => can(code))) void ensureEmployees();
  }, [active, activeTab]);

  // —— 冲销 / 取消域：分笔冲销、原路退款、分期合约取消 ——
  const cancellation = useOrderCancellation({ selectedOrder, setSelectedOrder, load, refreshCachedLedgerDetail: inlineEdit.refreshCachedLedgerDetail, actionRequest });
  const { openCancelTransaction } = cancellation;

  // —— 订单动作弹窗域：退款 / 分润配置 / 交付 / 下架 / 账号动作 ——
  const actionModals = useOrderActionModals({ selectedOrder, load, loadLedgerDetail, actionRequest });
  const { openOrderProfile, ...exposedActionModals } = actionModals;
  const {
    openAllocations, openRefund,
    openOrderRebate, openOrderSale, openOrderConsignment, openOrderOffsale,
  } = actionModals;

  const allocationDeepLinkOpened = useRef<number | null>(null);
  useEffect(() => {
    if (!initialAllocationOrderId || !canViewAllocation) { allocationDeepLinkOpened.current = null; return; }
    if (!active || activeTab !== "ledger" || allocationDeepLinkOpened.current === initialAllocationOrderId) return;
    allocationDeepLinkOpened.current = initialAllocationOrderId;
    void track("订单分润", openAllocations)(initialAllocationOrderId);
  }, [active, activeTab, canViewAllocation, initialAllocationOrderId, openAllocations]);

  const { closeAllocations } = actionModals;
  useEffect(() => {
    if (active && initialAllocationOrderId) return closeAllocations;
  }, [active, initialAllocationOrderId, closeAllocations]);

  const allocationNotificationRead = useRef<number | null>(null);
  useEffect(() => {
    if (!initialAllocationNotificationId) { allocationNotificationRead.current = null; return; }
    if (!active || !actionModals.allocationOpen || actionModals.actionOrder?.id !== initialAllocationOrderId
      || allocationNotificationRead.current === initialAllocationNotificationId) return;
    const notificationId = initialAllocationNotificationId;
    allocationNotificationRead.current = notificationId;
    void notificationsApi.markReadBatch([notificationId], "latest").then((result) => {
      if (!result.read_ids.includes(notificationId)) throw new Error("消息标记失败");
    }).catch(() => {
      allocationNotificationRead.current = null;
      appMessage.warning("分润已打开，但消息未能标记已读，请稍后重试");
    });
  }, [active, actionModals.allocationOpen, actionModals.actionOrder?.id, initialAllocationOrderId, initialAllocationNotificationId]);

  const [inventoryRefreshKey, setInventoryRefreshKey] = useState(0);


  // —— 台账列定义域：纯展示配置 + 点击转发 ——
  const expandedKey = inlineEdit.expandedOrderIds[0];
  const { triggerId, detailTriggerId, editorRegion, openFromRow, openFromDetail } = useOrderEditorFocus(
    useH5Viewport(), inlineEdit.inlineEditId != null
      && inlineEdit.ledgerOrderDetails[Number(expandedKey)]?.account.id === inlineEdit.inlineEditId ? expandedKey : null,
    inlineEdit.savingAccount || list.loading, track("编辑订单", openLedgerEditor),
  );
  const ledgerColumns = useLedgerColumns({
    editTriggerId: triggerId,
    ledgerDetails: inlineEdit.ledgerDetails,
    loadLedgerDetail,
    openLedgerEditor: openFromRow,
    openAllocations: track("订单分润", openAllocations),
    openRefund: track("资金收支", openRefund),
    openOrderProfile: track("账号资料", openOrderProfile),
    openOrderRebate: track("返点登记", openOrderRebate),
    openOrderSale: track("售出登记", openOrderSale),
    openOrderConsignment: track("寄售登记", openOrderConsignment),
    openCancelTransaction: track("取消交易", openCancelTransaction),
    openOrderOffsale: track("下架", openOrderOffsale),
  }, load, list.orders);

  const changeCreateType = (value: Parameters<typeof setCreateType>[0]) => {
    actionRequest.invalidate();
    setCreateType(value);
  };
  const modals = {
    ...exposedActionModals,
    ...cancellation,
    activeTab,
    createType,
    load,
    loadLedgerDetail,
    refreshCachedLedgerDetail: inlineEdit.refreshCachedLedgerDetail,
    setCreateType: changeCreateType,
    setInventoryRefreshKey,
  };
  return {
    feedback,
    activeTab,
    allowedTabs,
    inventoryRefreshKey,
    ledger: { list, editor: { ...inlineEdit, editorRegion, detailTriggerId, openLedgerEditor: openFromDetail }, ...ledgerColumns, operatorUsername: username },
    modals,
    setActiveTab,
    setCreateType: changeCreateType,
  };
}

export type OrdersPageModalsController = ReturnType<typeof useOrdersPageController>["modals"];
