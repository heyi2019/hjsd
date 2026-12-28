import { useMatch } from "react-router-dom";
import { useH5ListParent } from "@h5/shared/ui/useH5ListNavigation";
import { ORDER_LEDGER_DETAIL_PATH } from "@/business/businessCenter";
import { useEffect, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useOrderEditorFocus } from "../../shared/order_detail/editing/useOrderEditorFocus";
import type { Order } from "@/shared/api/types/orders";
import { useLedgerList } from "./query/useLedgerList";
import { useLedgerColumns } from "./table/useLedgerColumns";
import { useOrderCancellation } from "../actions/useOrderCancellation";
import { useOrderActionModals } from "../actions/useOrderActionModals";
import { useLedgerInlineEdit } from "./actions/useLedgerInlineEdit";
import { mergeLedgerOrderWithDetail } from "./query/ledger-order-merge";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "@/shared/state/session";
import { useActionOpening } from "../../shared/operations/useActionOpening";

export function useLedgerController({
  active, initialMine, initialFilters, initialAllocationOrderId, initialAllocationNotificationId,
}: Parameters<typeof useLedgerList>[0] & {
  initialAllocationOrderId?: number;
  initialAllocationNotificationId?: number;
}) {
  const { username, can } = useSession();
  const mobile = useH5Viewport();
  const detailRoute = useMatch(ORDER_LEDGER_DETAIL_PATH);
  const parent = useH5ListParent("/business/ledger");
  // 资金明细直达单笔订单，返回目标也是资金页。单行读取由 H5OrderLedgerDetail 负责。
  const deferPage = mobile && Boolean(detailRoute) && parent.split("?")[0] === "/funds";
  const list = useLedgerList({ active, initialMine, initialFilters, deferPage, mobile });
  const { setOrders, load } = list;
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  // 弹窗挂在页签外，离开台账时应让尚未完成的打开请求失效。
  const { request: actionRequest, track, feedback } = useActionOpening(active);

  // —— 表格详情 / 账号内联编辑枢纽 ——
  const inlineEdit = useLedgerInlineEdit({
    deferEmployees: deferPage,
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
  const needsEmployees = active && !deferPage && ["order.create", "report.read", "order.event.post", "finance.order.event.post", "inventory.sale"].some(code => can(code));
  useEffect(() => {
    if (needsEmployees) void ensureEmployees();
  }, [needsEmployees]);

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

  const expandedKey = inlineEdit.expandedOrderIds[0];
  const { triggerId, detailTriggerId, editorRegion, openFromRow, openFromDetail } = useOrderEditorFocus(
    mobile, inlineEdit.inlineEditId != null
      && inlineEdit.ledgerOrderDetails[Number(expandedKey)]?.account.id === inlineEdit.inlineEditId ? expandedKey : null,
    inlineEdit.savingAccount || list.loading, track("编辑订单", openLedgerEditor),
  );
  const ledgerColumns = useLedgerColumns({
    editTriggerId: triggerId,
    ledgerDetails: inlineEdit.ledgerDetails,
    loadLedgerDetail,
    openLedgerEditor: openFromRow,
    openAllocations,
    openRefund: track("资金收支", openRefund),
    openOrderProfile: track("账号资料", openOrderProfile),
    openOrderRebate: track("返点登记", openOrderRebate),
    openOrderSale: track("售出登记", openOrderSale),
    openOrderConsignment: track("寄售登记", openOrderConsignment),
    openCancelTransaction: track("取消交易", openCancelTransaction),
    openOrderOffsale: track("下架", openOrderOffsale),
  }, load, list.orders, active);

  return {
    actionRequest,
    feedback,
    ledger: {
      list,
      editor: {
        ...inlineEdit, editorRegion, detailTriggerId, openLedgerEditor: openFromDetail,
        openAllocation: mobile && canViewOrderAllocation(can) ? openAllocations : undefined,
      },
      ...ledgerColumns,
      operatorUsername: username,
    },
    modals: {
      ...exposedActionModals,
      reloadAfterAllocation: list.reloadAfterAllocation,
      allocationLink: { active, orderId: initialAllocationOrderId, notificationId: initialAllocationNotificationId },
      ...cancellation,
      load,
      loadLedgerDetail,
      refreshCachedLedgerDetail: inlineEdit.refreshCachedLedgerDetail,
    },
  };
}
