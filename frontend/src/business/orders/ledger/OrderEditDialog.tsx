import { useEffect, useMemo, useRef, useState } from "react";
import { InitialOrderCashflows } from "@/finance/cashflow/CashflowDetails";
import { captureReadScope } from "@/shared/api/client";
import { orderCashflowsApi, type OrderCashflowDetails } from "@/shared/api/orderCashflows.api";
import { createEntryRead } from "@/shared/state/entryRead";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { DetailLoading } from "@/shared/ui/PageLoading";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { useLedgerInlineEdit } from "./actions/useLedgerInlineEdit";
import { OrdersLedgerExpandedRow } from "./table/OrdersLedgerExpandedRow";

/** 从已授权的关联记录直达台账编辑，完整详情仍由编辑器重新读取并核验账号绑定。 */
export function OrderEditDialog({ orderId, accountId, orderType, onClose, onSaved }: {
  orderId: number; accountId: number; orderType?: string; onClose: () => void; onSaved: () => void;
}) {
  const { can, username, dataOwnerKey } = useSession();
  const mobile = useH5Viewport();
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<string>();
  const key = JSON.stringify([orderId, accountId, dataOwnerKey, attempt]);
  const session = useRequestSession(key);
  const allowed = can("order.update") && can("order.read");
  const readFlows = allowed && can("finance.detail.read");
  const initial = useMemo(() => {
    const entry = createEntryRead<OrderCashflowDetails>(location.hash.slice(1).split("?")[0]);
    return {
      entry,
      take: (id: number) => id === orderId && entry.hasCurrent()
        ? entry.read(() => orderCashflowsApi.listDetails(id, "all")) : undefined,
    };
  }, [orderId, key, readFlows]);
  const editor = useLedgerInlineEdit({ onDetailSaved: onSaved, onRefreshFailed: onSaved });
  const open = useRef(editor.openLedgerEditor);
  open.current = editor.openLedgerEditor;
  useEffect(() => {
    if (!allowed) return;
    const token = session.start();
    void preloadLedgerDetail();
    if (orderType) {
      void orderFormFieldsApi.list(orderType, true).catch(() => undefined);
      void orderFormFieldsApi.listSectionLabels(orderType).catch(() => undefined);
    }
    void open.current({ id: orderId, account_id: accountId }).then(() => {
      if (session.isCurrent(token)) setSettled(key);
    });
    if (readFlows) initial.entry.offer(orderCashflowsApi.listDetails(orderId, "all"), captureReadScope());
    return initial.entry.clear;
  }, [session, key, orderId, accountId, orderType, allowed, initial, readFlows]);
  if (!allowed) return null;
  const ready = settled === key && accountId === editor.inlineEditId && !!editor.editingAccount;
  const number = editor.ledgerOrderDetails[orderId]?.orders.find(row => row.order_id === orderId)?.order_no;
  return <FeatureModal open presentation="editor" title={number ? "编辑订单 " + number : "编辑订单"}
    width={980} footer={null} onCancel={onClose} dirty={ready} confirmLoading={editor.savingAccount}
    wrapClassName={mobile ? "order-detail-dialog h5-order-detail" : "order-detail-dialog registration-design desktop-form-dialog order-detail-design"}>
    {ready ? <InitialOrderCashflows.Provider value={initial.take}>
      {!mobile && <ErrorBanner error={editor.saveError} />}
      <OrdersLedgerExpandedRow order={{ id: orderId, account_id: accountId }} editor={{ ...editor, cancelInlineEdit: onClose }}
        operatorUsername={username} load={async () => onSaved()} />
    </InitialOrderCashflows.Provider> : settled === key ? <ErrorBanner error={{ message: "订单或账号已变化，请刷新后重试" }}
      onRetry={() => setAttempt(n => n + 1)} /> : <DetailLoading message="正在打开订单编辑…" />}
  </FeatureModal>;
}
