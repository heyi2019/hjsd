import { OrderProofFiles } from "./OrderProofFiles";
import { DesktopOrderDetail, type DesktopOrderDetailSummary } from "./DesktopOrderDetail";
import { ConfigProvider, Space } from "antd";
import { useState } from "react";
import { H5ActionBar } from "@h5/shared/ui/H5ActionBar";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { FormInstance } from "antd";
import type { AccountExecutionDetail, AccountExecutionEvent } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessRegistrationForm, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigScope, FieldConfigStatus, useOrderFormConfig } from "../../../shared/forms/configurable-field/context";
import { OrderDetailDeliverySection } from "./OrderDetailDeliverySection";
import { OrderDetailExecutionSection } from "./OrderDetailExecutionSection";
import { OrderDetailFinanceSection } from "./OrderDetailFinanceSection";
import { OrderDetailOperationSection } from "./OrderDetailOperationSection";
import { activeConsignmentListings } from "../operations/consignment-logic";
import { OrderDetailProfileSection } from "./OrderDetailProfileSection";
import { OrderDetailPartySection } from "./OrderDetailPartySection";
import type {
  OrderDetailMeta,
  OrderEmployeeOption,
  OrderEventDraft,
  OrderOperationDraft,
  OrderExecutionRow,
} from "./OrderDetail.shared";
import type { OrderDraft } from "./editing/editor-types";
import type { PartyAddition } from "./editing/editor-types";
import "./OrderDetail.css";
import "@h5/business/shared/order_detail/H5OrderDetail.css";

type OrderDetailViewProps = {
  meta: OrderDetailMeta;
  detail?: AccountExecutionDetail | null;
  account?: Account | null;
  executionRows: OrderExecutionRow[];
  operationEvents?: Record<string, AccountExecutionEvent[]>;
  cashflowOrderId?: number | null;
  onCashflowChanged?: () => void | Promise<void>;
  editing?: Account | null;
  eventDrafts?: Record<number, OrderEventDraft>;
  operationDrafts?: Partial<Record<string, OrderOperationDraft>>;
  onEventEdit?: (event: AccountExecutionEvent, changes: { amount?: string; note?: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }) => void;
  onOperationEdit?: (key: string, changes: Partial<OrderOperationDraft>) => void;
  onAddOperationRow?: (operationType: NonNullable<OrderOperationDraft["operation_type"]>) => void;
  onRemoveOperationRow?: (key: string) => void;
  onProfileChange?: (changes: Partial<Account>) => void;
  orderDrafts?: Record<number, OrderDraft>;
  onOrderEdit?: (orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) => void;
  onOrderExtraChange?: (orderId: number, key: string, value: unknown) => void;
  partyDrafts?: Record<number, PartyAddition[]>;
  onPartyEdit?: (orderId: number, addition: PartyAddition) => void;
  employees: OrderEmployeeOption[];
  operatorUsername?: string;
  extraForm?: FormInstance;
  /** 编辑态底部操作：保存 / 取消。不传则编辑态不渲染底部按钮（纯展示用）。 */
  onSave?: () => void;
  onCancel?: () => void;
  saving?: boolean;
  h5EditFooter?: boolean;
  desktopSummary?: DesktopOrderDetailSummary;
};

/** 详情容器：只负责「板块怎么摆」，板块内部各自独立成文件（见 OrderDetail*.tsx）。
 *  - 编辑态（行展开内联 / 移动端详情弹窗，无 Tab）：字段板块上下堆叠，操作明细最后展示，底部附保存/取消。
 *  - 只读态（行展开 / 库存详情弹窗）：字段板块分栏，操作明细最后展示。 */
export function OrderDetailView({
  meta,
  detail,
  account,
  editing,
  eventDrafts,
  operationDrafts,
  onEventEdit,
  onOperationEdit,
  onAddOperationRow,
  onRemoveOperationRow,
  onProfileChange,
  orderDrafts,
  onOrderEdit,
  onOrderExtraChange,
  partyDrafts,
  onPartyEdit,
  employees,
  operatorUsername,
  executionRows,
  operationEvents,
  cashflowOrderId,
  onCashflowChanged,
  extraForm,
  onSave,
  onCancel,
  saving,
  h5EditFooter,
  desktopSummary,
}: OrderDetailViewProps) {
  const mobile = useH5Viewport();
  const detailClass = mobile ? "order-detail" : "order-detail ui-desktop-detail-sections";
  const [cashflowBusy, setCashflowBusy] = useState(false);
  const creationType = detail?.orders.find((order) => order.order_no === meta.sourceOrderNo)?.order_type;
  const profileConfig = useOrderFormConfig(editing ? creationType : undefined);
  if (editing) {
    const actions = [
      <PermissionButton key="save" permission="order.update" type="primary" loading={saving} disabled={saving || cashflowBusy} onClick={() => onSave?.()}>保存修改</PermissionButton>,
      <PermissionButton key="cancel" permission="order.update" disabled={saving || cashflowBusy} onClick={() => onCancel?.()}>取消</PermissionButton>,
    ];
    return (
      <ConfigProvider componentDisabled={saving || cashflowBusy}>
        <div className={`${detailClass} order-detail--editing`}>
          <fieldset className="order-detail__editable" disabled={saving || cashflowBusy}>
            <OrderDetailProfileSection meta={meta} detail={detail} account={editing ?? account} editing onProfileChange={onProfileChange} orderDrafts={orderDrafts} employees={employees} />
            <BusinessRegistrationForm
              layout="horizontal"
              labelAlign="left"
              labelCol={{ flex: "108px" }}
              wrapperCol={{ flex: "auto" }} scope="INVEDIT" form={extraForm}>
              <FieldConfigStatus scope="PROFILE" ready={profileConfig.ready} error={profileConfig.error} retry={profileConfig.retry} />
              <FieldConfigScope scope="INVEDIT" active={Boolean(editing)}>
                <OrderDetailDeliverySection meta={meta} detail={detail} account={editing ?? account} employees={employees} editing orderDrafts={orderDrafts} onOrderExtraChange={onOrderExtraChange} onOrderEdit={onOrderEdit} onProfileChange={onProfileChange} eventDrafts={eventDrafts} onEventEdit={onEventEdit} operatorUsername={operatorUsername} />
                <OrderDetailOperationSection meta={meta} editing account={editing ?? account} orderType={detail?.orders.find((order) => order.order_id === meta.orderId)?.order_type ?? detail?.orders[0]?.order_type} eventDrafts={eventDrafts} operationDrafts={operationDrafts} onEventEdit={onEventEdit} onOperationEdit={onOperationEdit} onAddOperationRow={onAddOperationRow} onRemoveOperationRow={onRemoveOperationRow} onProfileChange={onProfileChange} employees={employees} operationEvents={operationEvents} activeListings={(detail?.orders ?? []).flatMap(activeConsignmentListings)} operatorUsername={operatorUsername} />
                <CustomFieldSections testIdSuffix="inventory-edit" className="ui-wrap-form-labels" />
              </FieldConfigScope>
            </BusinessRegistrationForm>
            <OrderDetailFinanceSection
              orderId={cashflowOrderId}
              onCashflowChanged={onCashflowChanged}
              refreshKey={detail}
              onCashflowBusyChange={setCashflowBusy}
              orderExtras={meta.orderExtras}
              orderDraft={meta.orderId ? orderDrafts?.[meta.orderId] : undefined}
              onOrderExtraChange={meta.orderId == null ? undefined : (key, value) => onOrderExtraChange?.(meta.orderId!, key, value)}
              employees={employees}
              editing
            />
            <OrderDetailPartySection
              meta={meta}
              detail={detail}
              editing
              partyDrafts={meta.orderId != null ? partyDrafts?.[meta.orderId] : undefined}
              onPartyEdit={onPartyEdit}
              orderDraft={meta.orderId ? orderDrafts?.[meta.orderId] : undefined}
              onOrderExtraChange={meta.orderId == null ? undefined : (key, value) => onOrderExtraChange?.(meta.orderId!, key, value)}
            />
            <OrderDetailExecutionSection
              rows={executionRows}
              editing
              eventDrafts={eventDrafts}
              onEventEdit={onEventEdit}
              orderDrafts={orderDrafts}
              onOrderEdit={onOrderEdit}
              onOrderExtraChange={onOrderExtraChange}
              employees={employees}
              operatorUsername={operatorUsername}
            />
          </fieldset>
          {h5EditFooter
            ? <H5ActionBar className="order-detail__h5-footer">{actions}</H5ActionBar>
            : <div className="order-detail__footer"><Space>{actions}</Space></div>}
        </div>
      </ConfigProvider>
    );
  }

  const sections = (
    <>
      <OrderDetailDeliverySection meta={meta} detail={detail} account={account} employees={employees} operatorUsername={operatorUsername} />
      <OrderDetailOperationSection meta={meta} account={account} operationEvents={operationEvents} operatorUsername={operatorUsername} />
      <OrderDetailFinanceSection
        orderId={cashflowOrderId}
        onCashflowChanged={onCashflowChanged}
        refreshKey={detail}
        orderExtras={meta.orderExtras}
        employees={employees}
      />
      <OrderDetailPartySection meta={meta} />
      <OrderDetailExecutionSection rows={executionRows} employees={employees} operatorUsername={operatorUsername} />
    </>
  );
  const profile = <OrderDetailProfileSection meta={meta} detail={detail} account={account} />;
  if (!mobile && desktopSummary) return (
    <DesktopOrderDetail summary={desktopSummary} orderNo={meta.sourceOrderNo}>
      {profile}
      {sections}
    </DesktopOrderDetail>
  );
  return (
    <div className={mobile ? "order-detail order-detail--read" : detailClass}
      key={mobile ? `${account?.id}:${cashflowOrderId ?? meta.orderId ?? meta.sourceOrderNo}` : undefined}>
      {!mobile && meta.sourceOrderNo && <OrderProofFiles key={meta.sourceOrderNo} orderNo={meta.sourceOrderNo} />}
      {profile}
      {mobile ? <div className="h5-detail-group h5-order-sections">{sections}</div> : sections}
    </div>
  );
}
