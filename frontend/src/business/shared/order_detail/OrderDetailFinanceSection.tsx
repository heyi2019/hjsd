import type { Pool } from "@/shared/api/types/finance";
import { OrderDetailDescriptions } from "./OrderDetailDescriptions";
import { Descriptions, Input, Typography } from "antd";
import { useMemo } from "react";
import dayjs from "dayjs";
import type { OrderCashflowDetail } from "../../../shared/api/orderCashflows.api";
import type { AccountExecutionOrder } from "../../../shared/api/types/account-execution";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { EmployeeSelectControl } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { useSession } from "../../../shared/state/session";
import { DateField } from "../../../shared/ui";
import { CashflowDetails, CashflowPoolSelect } from "../../../finance/cashflow/CashflowDetails";
import { OrderDetailSection, canEditCashflowAmount, isEditableCashflowEvent, type OrderDetailMeta, type OrderEventDraft } from "./OrderDetail.shared";
import { OrderDetailMoneyInput } from "./OrderDetailMoneyInput";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailFields } from "@h5/shared/ui/H5Detail/H5DetailFields";
import type { OrderDetailEditor, OrderDraft } from "./editing/editor-types";
import type { CashflowChanges } from "./editing/cashflow-drafts";

/** 订单详情与资金收支弹窗共用同一笔手工收支和返点明细。 */
export function OrderDetailFinanceSection({
  orderId,
  managed,
  order,
  eventDrafts,
  onEventEdit,
  onOrderEdit,
  orderExtras,
  editing,
  orderDraft,
  onOrderExtraChange,
  pools = [],
  employees = [],
  onCashflowChanged,
  onCashflowBusyChange,
  refreshKey,
  showAmountSyncHint,
}: {
  orderId?: number | null;
  managed?: boolean;
  order?: AccountExecutionOrder;
  eventDrafts?: Record<number, OrderEventDraft>;
  onEventEdit?: OrderDetailEditor["updateEventDraft"];
  onOrderEdit?: OrderDetailEditor["updateOrderDraft"];
  orderExtras: OrderDetailMeta["orderExtras"];
  editing?: boolean;
  orderDraft?: OrderDraft;
  onOrderExtraChange?: (key: string, value: unknown) => void;
  pools?: Pool[];
  employees?: EmployeeOption[];
  onCashflowChanged?: () => void | Promise<void>;
  onCashflowBusyChange?: (busy: boolean) => void;
  refreshKey?: unknown;
  showAmountSyncHint?: boolean;
}) {
  const financeFields = useMemo(() => orderExtras.filter((field) => field.section === "FINANCE"), [orderExtras]);
  const mobile = useH5Viewport();
  const { can } = useSession();
  const linkedEvents = useMemo(() => {
    const events = new Map<string, AccountExecutionOrder["events"][number]>();
    for (const event of order?.events ?? []) {
      if (isEditableCashflowEvent(event) && event.is_posted && event.cashflows?.length === 1) {
        events.set(event.cashflows[0].flow_no, event);
      }
    }
    return events;
  }, [order]);
  function editCells(row: OrderCashflowDetail) {
    const event = linkedEvents.get(row.flow_no);
    const manual = row.kind === "MANUAL";
    const direct = manual || row.amount_only;
    const details = !row.amount_only || row.editable_details;
    const separateNote = event?.event_type === "BUY" || event?.event_type === "SELL";
    if (!order || !onOrderEdit || !onEventEdit || event?.can_edit_funding === false) return;
    if (!direct && (!event || (event.event_type === "REBATE") !== (row.kind === "REBATE"))) return;
    const draft = orderDraft?.manualCashflows?.[row.flow_no];
    const original = draft?.original ?? row;
    const action = event && eventDrafts?.[event.id];
    const changes = direct ? draft?.changes : action;
    const change = (patch: CashflowChanges) => {
      if (direct || "pool_id" in patch || (separateNote && "note" in patch)) {
        onOrderEdit(order.order_id, { manualCashflows: {
          ...orderDraft?.manualCashflows, [row.flow_no]: { original, changes: { ...draft?.changes, ...patch } },
        } });
      } else if (event) onEventEdit(event, patch);
    };
    const note = (separateNote ? draft?.changes : changes)?.note ?? original.note;
    const invalidNote = Boolean(manual && draft && !note.trim());
    const time = changes?.occurred_at ?? event?.occurred_at ?? original.created_at;
    const lockedAmount = event && !canEditCashflowAmount(event, order);
    const refunded = event && order.events.some(item => item.offset_event_id === event.id && item.event_type === "CANCEL" && item.is_posted && Number(item.amount) > 0);
    const editablePool = details && !refunded && row.category !== "INSTALLMENT_PAYMENT" && row.category !== "CANCEL"
      && can("order.event.post") && (manual || event || row.amount_only);
    return {
      pool: editablePool && original.pool_id != null
        ? <CashflowPoolSelect row={original} pools={pools} value={draft?.changes.pool_id ?? original.pool_id}
            onChange={pool_id => change({ pool_id })} /> : undefined,
      amount: lockedAmount ? undefined : <OrderDetailMoneyInput label={`编辑金额 ${row.flow_no}`} positive
        value={changes?.amount ?? original.amount} onChange={amount => change({ amount })} />,
      created_at: !details ? undefined : <DateField aria-label={`编辑创建时间 ${row.flow_no}`} showTime={{ format: "HH:mm" }} format="YYYY-MM-DD HH:mm"
        allowClear={false} value={time ? dayjs(time) : null} onChange={date => { if (date) change({ occurred_at: date.format("YYYY-MM-DDTHH:mm:ss") }); }} />,
      operator: !details ? undefined : <EmployeeSelectControl aria-label={`编辑操作人 ${row.flow_no}`} mode="multiple" placeholder={original.operator || "选择操作人"} employees={employees}
        value={changes?.operator_user_ids ?? original.operator_user_ids} onChange={ids => {
          if (row.category !== "INSTALLMENT_PAYMENT" || ids.length) change({ operator_user_ids: ids });
        }} />,
      note: details ? <>
        <Input aria-label={`编辑收支备注 ${row.flow_no}`} value={note} aria-invalid={invalidNote} status={invalidNote ? "error" : undefined}
          onChange={input => change({ note: input.target.value })} />
        {invalidNote && <Typography.Text type="danger">请输入收支备注</Typography.Text>}
      </> : undefined,
    };
  }
  return <OrderDetailSection className="order-detail__section--finance order-finance-list" title="资金明细" mobileLazy={!editing}
    titleHelp={showAmountSyncHint && !mobile ? "同一笔流水的金额与资金明细同步" : undefined}>
    <div className="order-detail__meta">
      {financeFields.length ? <div className="order-detail__meta-group">
        <div className="order-detail__meta-group-title">费用与资金补充信息</div>
        {mobile && !editing ? <H5DetailFields fields={financeFields} /> : <OrderDetailDescriptions columns={4}>
          {financeFields.map((field) => <Descriptions.Item key={field.key} label={field.label}>
            {editing ? <Input aria-label={`编辑${field.label}`} value={String(orderDraft?.form_extra?.[field.key] ?? field.value ?? "")} onChange={(event) => onOrderExtraChange?.(field.key, event.target.value)} /> : field.value}
          </Descriptions.Item>)}
        </OrderDetailDescriptions>}
      </div> : null}
      {orderId != null ? <CashflowDetails orderId={orderId} scope="all" users={employees} onChanged={() => onCashflowChanged?.()} onBusyChange={onCashflowBusyChange} refreshKey={refreshKey} showTitle={false} h5DetailTable
        orderEditor={managed && can("order.update") ? editing ? editCells : "view" : undefined} />
        : <Typography.Text type="secondary">暂无资金明细</Typography.Text>}
    </div>
  </OrderDetailSection>;
}
