import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import type { Order } from "@/shared/api/types/orders";
import type { BusinessCenterEntryTab } from "@/business/businessCenter";
import { OrderDetail, UnboundOrderDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import type { DesktopOrderDetailSummary } from "@/business/shared/order_detail/DesktopOrderDetail";
import type { OrderPartyLink } from "@/business/shared/order_detail/OrderDetail.shared";
import { partyDetailPath } from "@/shared/lib/partyNavigation";
import { ReferenceDataErrors } from "@/business/shared/order_detail/editing/ReferenceDataErrors";
import type { useLedgerInlineEdit } from "../actions/useLedgerInlineEdit";
import { OrderPartyLink as OrderPendingPartyLink } from "./OrderPartyLink";

type LedgerDetailEditor = Pick<ReturnType<typeof useLedgerInlineEdit>,
  | "addOperationDraft" | "cancelInlineEdit" | "editingAccount" | "employeeError" | "employees" | "pools"
  | "eventDrafts" | "inlineEditId" | "invEditExtraForm" | "ledgerOrderDetailLoading" | "ledgerOrderDetails" | "loadLedgerDetail"
  | "operationDrafts" | "orderDrafts" | "partyDrafts" | "poolError" | "refreshCachedLedgerDetail"
  | "removeOperationDraft" | "retryEmployees" | "retryPools" | "saveInline" | "savingAccount" | "saveError"
  | "updateEditingAccount" | "updateEventDraft" | "updateOperationDraft" | "updateOrderDraft" | "updatePartyDraft"
>;

export function OrdersLedgerExpandedRow({ order, editor, load, operatorUsername, onNavigate, h5EditFooter, showPartyFallback, desktopSummary }: {
  order: Order | Pick<Order, "id" | "account_id">;
  editor: LedgerDetailEditor;
  load: () => Promise<void>;
  operatorUsername: string;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  h5EditFooter?: boolean;
  showPartyFallback?: boolean;
  desktopSummary?: DesktopOrderDetailSummary;
}) {
  const partyFallback = showPartyFallback && "order_no" in order ? <OrderPendingPartyLink order={order} onSaved={load} /> : null;
  if (order.account_id == null) return <>{partyFallback}<UnboundOrderDetail orderId={order.id} ledgerRow={"order_no" in order ? order : undefined} desktopSummary={desktopSummary} /></>;
  const detail = editor.ledgerOrderDetails[order.id];
  if (!detail) return <>{partyFallback}{editor.ledgerOrderDetailLoading[order.id] ? <DetailLoading message="正在加载订单详情…" /> : (
    <div role="alert">订单详情加载失败，请重新加载 <LocalActionButton size="small" onRetry={(event) => { event.stopPropagation(); void editor.loadLedgerDetail(order); }}>重新加载订单详情</LocalActionButton></div>
  )}</>;

  return (<>
    {partyFallback}
    {editor.inlineEditId === detail.account.id ? <ReferenceDataErrors employeeError={editor.employeeError} poolError={editor.poolError} retryEmployees={editor.retryEmployees} retryPools={editor.retryPools} /> : null}
    <OrderDetail
      row={detail.account}
      detail={detail}
      contextOrderId={order.id}
      loading={Boolean(editor.ledgerOrderDetailLoading[order.id])}
      onCashflowChanged={async () => { await Promise.all([load(), editor.refreshCachedLedgerDetail(order.id, detail.account.id)]); }}
      onPartyClick={(party: OrderPartyLink) => onNavigate?.(partyDetailPath(party.entityType, party.id, Boolean(h5EditFooter)).slice(1))}
      editing={editor.inlineEditId === detail.account.id ? editor.editingAccount : undefined}
      eventDrafts={editor.eventDrafts}
      operationDrafts={editor.operationDrafts}
      onEventEdit={editor.updateEventDraft}
      onOperationEdit={editor.updateOperationDraft}
      onAddOperationRow={editor.addOperationDraft}
      onRemoveOperationRow={editor.removeOperationDraft}
      onProfileChange={editor.updateEditingAccount}
      orderDrafts={editor.orderDrafts}
      onOrderEdit={editor.updateOrderDraft}
      onOrderExtraChange={(orderId, key, value) => editor.updateOrderDraft(orderId, { form_extra: { [key]: value } })}
      partyDrafts={editor.partyDrafts}
      onPartyEdit={editor.updatePartyDraft}
      pools={editor.pools}
      employees={editor.employees}
      operatorUsername={operatorUsername}
      extraForm={editor.invEditExtraForm}
      onSave={editor.saveInline}
      onCancel={editor.cancelInlineEdit}
      saving={editor.savingAccount}
      saveError={editor.saveError}
      h5EditFooter={h5EditFooter}
      desktopSummary={desktopSummary}
    />
  </>);
}
