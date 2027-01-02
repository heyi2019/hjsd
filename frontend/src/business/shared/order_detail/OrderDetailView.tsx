import { DetailLoading } from "@/shared/ui/PageLoading";
import type { Pool } from "@/shared/api/types/finance";
import { canEditCashflowAmount } from "./OrderDetail.shared";
import { OrderProofFiles } from "./OrderProofFiles";
import { DesktopOrderDetail, type DesktopOrderDetailSummary } from "./DesktopOrderDetail";
import { ConfigProvider, Space, Tabs } from "antd";
import { AllocationFocus } from "./allocationFocus";
import { startTransition, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useH5OrderEditScroll } from "@h5/business/shared/order_detail/useH5OrderEditScroll";
import type { NormalizedError } from "../../../shared/api/client";
import { H5ActionBar } from "@h5/shared/ui/H5ActionBar";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { FormInstance } from "antd";
import type { AccountExecutionDetail, AccountExecutionEvent } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import { BusinessRegistrationForm, ErrorBanner, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, FieldConfigLoadingGroup, FieldConfigStatus, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { OrderDetailDeliverySection } from "./delivery/OrderDetailDeliverySection";
import { OrderDetailExecutionSection } from "./OrderDetailExecutionSection";
import { OrderDetailFinanceSection } from "./OrderDetailFinanceSection";
import { OrderDetailOperationSection } from "./OrderDetailOperationSection";
import { activeConsignmentListings } from "../operations/consignment/consignment-logic";
import { OrderDetailProfileSection } from "./profile/OrderDetailProfileSection";
import { OrderDetailAllocationSection } from "./OrderDetailAllocationSection";
import { OrderDetailPartySection } from "./parties/OrderDetailPartySection";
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
import "@h5/business/shared/order_detail/H5OrderEdit.css";

type OrderDetailViewProps = {
  refreshing?: boolean;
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
  pools?: Pool[];
  employees: OrderEmployeeOption[];
  operatorUsername?: string;
  extraForm?: FormInstance;
  /** 编辑态底部操作：保存 / 取消。不传则编辑态不渲染底部按钮（纯展示用）。 */
  onSave?: () => void;
  onCancel?: () => void;
  saving?: boolean;
  saveError?: NormalizedError | null;
  h5EditFooter?: boolean;
  tabbed?: boolean;
  desktopSummary?: DesktopOrderDetailSummary;
};

/** 详情容器：只负责「板块怎么摆」，板块内部各自独立成文件（见 OrderDetail*.tsx）。
 *  - 编辑态（行展开内联 / 移动端详情弹窗，无 Tab）：字段板块上下堆叠，操作明细最后展示，底部附保存/取消。
 *  - 只读态（行展开 / 库存详情弹窗）：字段板块分栏，操作明细最后展示。 */
export function OrderDetailView({
  refreshing,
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
  pools,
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
  saveError,
  h5EditFooter,
  tabbed,
  desktopSummary,
}: OrderDetailViewProps) {
  const mobile = useH5Viewport();
  const detailClass = mobile ? "order-detail" : "order-detail ui-desktop-detail-sections";
  const [cashflowBusy, setCashflowBusy] = useState(false);
  const focusOrder = useContext(AllocationFocus);
  const [desktopTab, setDesktopTab] = useState(focusOrder != null && focusOrder === cashflowOrderId ? "delivery" : "finance");
  const isEditing = Boolean(editing);
  const activeListings = useMemo(
    () => isEditing ? (detail?.orders ?? []).flatMap(activeConsignmentListings) : [],
    [isEditing, detail?.orders],
  );
  const creationType = detail?.orders.find((order) => order.order_no === meta.sourceOrderNo)?.order_type;
  const profileConfig = useOrderFormConfig(editing ? creationType : undefined);
  const editScope = editing ? "INVEDIT" : undefined;
  const editConfig = useOrderFormConfig(editScope);
  const { labels: editLabels } = useOrderFormSectionLabels(editScope);
  const editRef = useH5OrderEditScroll(Boolean(mobile && editing && h5EditFooter), mobile && !saving ? saveError : null);
  const orderKey = mobile ? `${editing?.id ?? account?.id}:${cashflowOrderId ?? meta.orderId ?? meta.sourceOrderNo}` : undefined;
  const managed = Boolean((mobile && h5EditFooter) || (editing && onOrderEdit && onEventEdit));
  if (editing) {
    const expanded = !mobile && desktopSummary;
    const operationOrder = detail?.orders.find((order) => order.order_id === meta.orderId) ?? detail?.orders[0];
    const editOrder = managed ? detail?.orders.find(order => order.order_id === cashflowOrderId) : undefined;
    const actions = [
      <PermissionButton key="save" permission="order.update" type="primary" loading={saving} disabled={saving || cashflowBusy || !profileConfig.ready || !editConfig.ready} onClick={() => onSave?.()}>保存修改</PermissionButton>,
      <PermissionButton key="cancel" permission="order.update" disabled={saving || cashflowBusy} onClick={() => onCancel?.()}>取消</PermissionButton>,
    ];
    const sections = (
      <>
        <BusinessRegistrationForm
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} scope="INVEDIT" form={extraForm}>
          <FieldConfigStatus scope="PROFILE" ready={profileConfig.ready} error={profileConfig.error} retry={profileConfig.retry} />
          <FieldConfigBoundary scope="INVEDIT" state={editConfig} labels={editLabels} keepMounted>
            <OrderDetailDeliverySection meta={meta} detail={detail} account={editing} employees={employees} editing orderDrafts={orderDrafts} onOrderExtraChange={onOrderExtraChange} onOrderEdit={onOrderEdit} onProfileChange={onProfileChange} eventDrafts={eventDrafts} onEventEdit={onEventEdit} operatorUsername={operatorUsername} />
            <OrderDetailOperationSection meta={meta} editing account={editing} orderType={operationOrder?.order_type} orderStatus={operationOrder?.status} eventDrafts={eventDrafts} operationDrafts={operationDrafts} onEventEdit={onEventEdit} onOperationEdit={onOperationEdit} onAddOperationRow={onAddOperationRow} onRemoveOperationRow={onRemoveOperationRow} onProfileChange={onProfileChange} employees={employees} operationEvents={operationEvents} activeListings={activeListings} operatorUsername={operatorUsername} />
            <CustomFieldSections testIdSuffix="inventory-edit" className="ui-wrap-form-labels" />
          </FieldConfigBoundary>
        </BusinessRegistrationForm>
        <OrderDetailFinanceSection
          orderId={cashflowOrderId}
          managed={managed}
          order={editOrder}
          eventDrafts={eventDrafts}
          onEventEdit={onEventEdit}
          onOrderEdit={onOrderEdit}
          onCashflowChanged={onCashflowChanged}
          refreshKey={detail}
          onCashflowBusyChange={setCashflowBusy}
          orderExtras={meta.orderExtras}
          orderDraft={meta.orderId ? orderDrafts?.[meta.orderId] : undefined}
          onOrderExtraChange={meta.orderId == null ? undefined : (key, value) => onOrderExtraChange?.(meta.orderId!, key, value)}
          employees={employees}
          pools={pools}
          editing
          showAmountSyncHint={Boolean(expanded) && editOrder?.events.some(event => canEditCashflowAmount(event, editOrder))}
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
          order={editOrder}
          editing
          eventDrafts={eventDrafts}
          onEventEdit={onEventEdit}
          orderDrafts={orderDrafts}
          onOrderEdit={onOrderEdit}
          onOrderExtraChange={onOrderExtraChange}
          employees={employees}
          operatorUsername={operatorUsername}
        />
      </>
    );
    const editor = (
        <div key={orderKey} ref={editRef} className={`${detailClass} order-detail--editing`}>
          {(mobile || expanded) && <ErrorBanner error={saveError} />}
          <fieldset className="order-detail__editable" disabled={saving || cashflowBusy}>
            {!expanded && meta.sourceOrderNo && <OrderProofFiles key={meta.sourceOrderNo} orderNo={meta.sourceOrderNo} inline editing />}
            <OrderDetailProfileSection meta={meta} detail={detail} account={editing} editing onProfileChange={onProfileChange} orderDrafts={orderDrafts} employees={employees} />
            {mobile ? <div className="h5-detail-group h5-order-sections">{sections}</div> : sections}
          </fieldset>
          {h5EditFooter
            ? <H5ActionBar className="order-detail__h5-footer">{actions}</H5ActionBar>
            : <div className="order-detail__footer">
                <Space>{expanded ? [...actions].reverse() : actions}</Space>
              </div>}
        </div>
    );
    return (
      <ConfigProvider componentDisabled={saving || cashflowBusy}>
        {expanded
          ? <DesktopOrderDetail summary={expanded} orderNo={meta.sourceOrderNo} editing>{editor}</DesktopOrderDetail>
          : editor}
      </ConfigProvider>
    );
  }

  const allocation = cashflowOrderId != null && <OrderDetailAllocationSection key={cashflowOrderId}
    orderId={cashflowOrderId} employees={employees} refreshKey={detail} />;
  const renderSections = () => (
    <>
      <OrderDetailDeliverySection meta={meta} detail={detail} account={account} employees={employees} operatorUsername={operatorUsername} />
      <OrderDetailOperationSection meta={meta} account={account} operationEvents={operationEvents} operatorUsername={operatorUsername} />
      <OrderDetailFinanceSection
        orderId={cashflowOrderId}
        managed={managed}
        onCashflowChanged={onCashflowChanged}
        refreshKey={detail}
        orderExtras={meta.orderExtras}
        employees={employees}
      />
      <OrderDetailPartySection meta={meta} />{allocation}
      <OrderDetailExecutionSection rows={executionRows} employees={employees} operatorUsername={operatorUsername} />
    </>
  );
  const profile = <OrderDetailProfileSection meta={meta} detail={detail} account={account} />;
  if (!mobile && desktopSummary) return (
    <DesktopOrderDetail summary={desktopSummary} orderNo={meta.sourceOrderNo}>
      <FieldConfigLoadingGroup refreshing={refreshing}>
        {profile}
        {renderSections()}
      </FieldConfigLoadingGroup>
    </DesktopOrderDetail>
  );
  return (
    <div className={mobile ? "order-detail order-detail--read" : detailClass}
      key={orderKey}>
      {!mobile && !tabbed && meta.sourceOrderNo && <OrderProofFiles key={meta.sourceOrderNo} orderNo={meta.sourceOrderNo} />}
      {!mobile && tabbed && <Tabs className="order-detail-design__tabs" activeKey={desktopTab} onChange={setDesktopTab}
          tabBarExtraContent={meta.sourceOrderNo && <OrderProofFiles key={meta.sourceOrderNo} orderNo={meta.sourceOrderNo} />}
          items={[
          { key: "finance", label: "订单收支" }, { key: "operations", label: "运营记录" },
          { key: "profile", label: "账号资料" }, { key: "delivery", label: "交付与参与方" },
        ]} />}
      <FieldConfigLoadingGroup refreshing={refreshing}>
      {!mobile && !tabbed ? <>{profile}{renderSections()}</> : mobile ? <>{profile}
        {detail && <MobileOrderSections refreshing={refreshing}>{renderSections()}</MobileOrderSections>}</> : <>
        {desktopTab === "finance" && <OrderDetailFinanceSection orderId={cashflowOrderId} managed={managed}
          onCashflowChanged={onCashflowChanged} refreshKey={detail} orderExtras={meta.orderExtras} employees={employees} />}
        {desktopTab === "operations" && <><OrderDetailOperationSection meta={meta} account={account} operationEvents={operationEvents} operatorUsername={operatorUsername} />
          <OrderDetailExecutionSection rows={executionRows} employees={employees} operatorUsername={operatorUsername} /></>}
        {desktopTab === "profile" && profile}
        {desktopTab === "delivery" && <><OrderDetailDeliverySection meta={meta} detail={detail} account={account} employees={employees} operatorUsername={operatorUsername} />
          <OrderDetailPartySection meta={meta} />{allocation}</>}
      </>}
      </FieldConfigLoadingGroup>
    </div>
  );
}

// 只读首屏先提交账号资料，后续分区渲染可被返回或切单中断。编辑表单始终同步挂载。
function MobileOrderSections({ refreshing, children }: { refreshing?: boolean; children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!ready && !refreshing) startTransition(() => setReady(true));
  }, [ready, refreshing]);
  return <div className="h5-detail-group h5-order-sections" aria-busy={!ready}>
    {ready ? children : refreshing ? null : <DetailLoading message="正在加载订单明细…" />}
  </div>;
}
