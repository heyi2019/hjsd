import { EvidenceImagesField, FundEvidenceField } from "@/business/shared/forms/EvidenceImagesField";
import { countCustomFields } from "@/shared/lib/formExtra";
import { StopOutlined } from "@ant-design/icons";
import { Form, Input, Typography } from "antd";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CancellationFields } from "@/business/shared/cancellation/CancellationFields";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { DateField, MoneyInput, Select, BusinessRegistrationModal, ErrorBanner, dateValueFromEvent, dateValueProps } from "../../../shared/ui";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import { executionActionLabel, money } from "../../../shared/lib/format";
import { cancelRefundIntro, installmentCancelLabel } from "@/business/shared/cancellation/cancellationCopy";
import { InstallmentRefundFields } from "@/business/shared/cancellation/InstallmentRefundFields";
import { requiredMoneyRules } from "../../../shared/lib/validators";
import { InventoryCancellationDialog } from "../../shared/cancellation/InventoryCancellationDialog";
import { InventoryAccountSummary } from "../../shared/inventory/InventoryAccountSummary";
import { type OrdersPageModalsController } from "../useOrdersPageController";

type SharedCancellationDialogController = Pick<OrdersPageModalsController,
  "cancelForm"
  | "cancelError"
  | "cancelOrderTarget"
  | "cancelPools"
  | "cancelScope"
  | "cancelSubmitting"
  | "closeCancelTransaction"
  | "hasSharedCancellation"
  | "sharedCancellationEvent"
  | "submitCancelTransaction"
>;

export function SharedCancellationDialog({ controller }: { controller: SharedCancellationDialogController }) {
  const {
    cancelForm,
    cancelError,
    cancelOrderTarget,
    cancelPools,
    cancelScope,
    cancelSubmitting,
    closeCancelTransaction,
    hasSharedCancellation,
    sharedCancellationEvent,
    submitCancelTransaction,
  } = controller;
  const saleRefund = cancelScope === "ORDERCANC";
  const refundOnly = saleRefund && cancelOrderTarget?.account_id == null;
  const actionLabel = refundOnly ? "登记退款" : "取消";
  const limitLabel = cancelOrderTarget?.order_type === "DG" ? "按实收佣金扣除已退款，可退" : "可退客户金额";
  return (
    <InventoryCancellationDialog
      inventoryRefundDesign={!saleRefund}
      saleRefundLabel={saleRefund ? limitLabel : undefined}
      summary={cancelOrderTarget ? <InventoryAccountSummary order={cancelOrderTarget} showYuan={saleRefund} /> : undefined}
      open={hasSharedCancellation}
      title={cancelOrderTarget ? `${actionLabel} · ${cancelOrderTarget.order_no}` : actionLabel}
      amount={sharedCancellationEvent?.remaining ?? "0.00"}
      allowZeroRefund={!refundOnly}
      pools={cancelPools}
      form={cancelForm}
      scope={cancelScope}
      submitting={cancelSubmitting}
      error={cancelError}
      okText={refundOnly ? "确认退款" : "确认取消"}
      amountLabel={cancelScope === "INVREFUND" ? "退回金额" : "退款金额"}
      accountLabel={cancelScope === "INVREFUND" ? "收款账户" : "付款账户"}
      onCancel={closeCancelTransaction}
      onFinish={(values) => void submitCancelTransaction({ ...values, cancelled_on: cancelForm.getFieldValue("cancelled_on") })}
      description={refundOnly
        ? <p className="muted">{limitLabel} ¥{money(sharedCancellationEvent?.remaining ?? "0.00")}，退款将从所选付款账户支出，不变更库存。</p>
        : cancelScope === "INVREFUND"
        ? <p className="muted">按实际退回金额登记退款（剩余可退 ¥{money(sharedCancellationEvent?.remaining ?? "0.00")}）；取消后账号退出库存，原有资金收支仍计入利润。</p>
        : <p className="muted">{limitLabel} ¥{money(sharedCancellationEvent?.remaining ?? "0.00")}，退款金额将从所选付款账户支出；取消售出后账号回到库存，历史轨迹保留。</p>}
    />
  );
}

type CancelTransactionModalController = Pick<OrdersPageModalsController,
  "cancelEmployees"
  | "cancelError"
  | "cancelForm"
  | "cancelInstallmentTarget"
  | "cancelOrderTarget"
  | "cancelPools"
  | "cancelScope"
  | "cancelSubmitting"
  | "cancelableEventsForScope"
  | "closeCancelTransaction"
  | "hasSharedCancellation"
  | "submitCancelTransaction"
>;

export function CancelTransactionModal({ controller }: { controller: CancelTransactionModalController }) {
  const {
    cancelEmployees,
    cancelError,
    cancelForm,
    cancelInstallmentTarget,
    cancelOrderTarget,
    cancelPools,
    cancelScope,
    cancelSubmitting,
    cancelableEventsForScope,
    closeCancelTransaction,
    hasSharedCancellation,
    submitCancelTransaction,
  } = controller;
  const scope = cancelInstallmentTarget ? "INVCANCEL" : cancelScope;
  const open = Boolean(cancelInstallmentTarget || (cancelOrderTarget && !hasSharedCancellation));
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const amountKey = cancelInstallmentTarget || scope === "INVREFUND" ? "refund_amount" : "cancel_amount";
  const refund = Form.useWatch(amountKey, cancelForm);
  const submitLabel = cancelInstallmentTarget ? installmentCancelLabel(refund) : "确认取消";
  const hasEvents = Boolean(cancelOrderTarget && cancelableEventsForScope(cancelOrderTarget, cancelScope).length);
  const mobile = useH5Viewport();
  const customFieldCount = countCustomFields(fieldConfig.config);
  return (
      <BusinessRegistrationModal
        wrapClassName="order-cancellation-modal registration-design"
        h5FormCards h5Sheet="adaptive" footer={mobile ? null : undefined}
        desktopPresentation={{ icon: <StopOutlined aria-hidden /> }}
        title={cancelInstallmentTarget ? `取消 · ${cancelInstallmentTarget.inst_no}` : cancelOrderTarget ? `取消 · ${cancelOrderTarget.order_no}` : "取消"}
        fieldCount={2 + (cancelInstallmentTarget ? 2 : hasEvents ? 4 : 0) + customFieldCount}
        open={open}
        confirmLoading={cancelSubmitting}
        onCancel={closeCancelTransaction}
        okText={submitLabel}
        okButtonProps={{ danger: true }}
        onOk={() => void cancelForm.submit()}
        formProps={{
          scope: cancelInstallmentTarget ? "INVCANCEL" : cancelScope,
          form: cancelForm,
          onFinish: submitCancelTransaction,
          disabled: cancelSubmitting,
        }}
        renderContent={(registrationForm) => (
          <>
            <ErrorBanner error={cancelError} />
            {cancelOrderTarget ? <InventoryAccountSummary order={cancelOrderTarget} /> : null}
            {registrationForm}
          </>
        )}
      >
        <FieldConfigBoundary scope={scope} state={fieldConfig} labels={labels} keepMounted>
        <Typography.Paragraph type="secondary" className="ui-grid-full">
          {cancelInstallmentTarget
            ? cancelRefundIntro(mobile)
            : cancelScope === "INVREFUND"
              ? "登记入库退款，退回金额进入所选资金账户，可登记部分退款。"
              : "登记售出退款，金额退还客户，可登记部分退款。"}
        </Typography.Paragraph>
        <CancellationFields title="取消信息" testIdSuffix="order-cancel" customFieldCount={customFieldCount}
          permission={cancelInstallmentTarget ? "installment.cancel" : cancelScope === "INVREFUND" ? "inventory.cancel" : "order.cancel"}
          submitText={submitLabel} pending={cancelSubmitting}>
        {cancelInstallmentTarget && <InstallmentRefundFields paidAmount={cancelInstallmentTarget.paid_amount} />}
        {cancelOrderTarget && cancelableEventsForScope(cancelOrderTarget, cancelScope).length > 0 ? (
          <div className="order-cancel-meta">
            <CfgItem
              name="offset_event_id"
              label={cancelScope === "INVREFUND" ? "入库流水" : "售出流水"}
              fixedLabel={cancelScope === "INVREFUND" ? "入库流水" : "售出流水"}
              rules={[{ required: true, message: cancelScope === "INVREFUND" ? "请选择入库流水" : "请选择售出流水" }]}
            >
              <Select
                placeholder={cancelScope === "INVREFUND" ? "请选择入库流水" : "请选择退款对应的动作"}
                options={cancelableEventsForScope(cancelOrderTarget, cancelScope).map(({ event, remaining }) => ({
                  value: event.id,
                  label: `${executionActionLabel(event.event_type, cancelOrderTarget.order_type)} · ${event.event_no} · ¥${money(event.amount)}（剩余可冲 ¥${money(remaining)}）`,
                }))}
                onChange={(value: number) => {
                  const target = cancelableEventsForScope(cancelOrderTarget, cancelScope).find((item) => item.event.id === value);
                  if (target) cancelForm.setFieldsValue({
                    [cancelScope === "INVREFUND" ? "refund_amount" : "cancel_amount"]: target.remaining,
                    pool_id: target.event.pool_id ?? undefined,
                    // 切换冲销流水后操作人不沿用上一笔：清空交给写路径按当前会话兜底解析（#19）。
                    operator_user_ids: undefined,
                  });
                }}
              />
            </CfgItem>
            <CfgItem name={cancelScope === "INVREFUND" ? "refund_amount" : "cancel_amount"} label={cancelScope === "INVREFUND" ? "入账金额" : "退款金额"} rules={requiredMoneyRules(cancelScope === "INVREFUND" ? "入账金额" : "退款金额")} labelHelp="填写剩余可退金额为全额退款；小于剩余金额即为部分退款">
              <MoneyInput aria-label={cancelScope === "INVREFUND" ? "入账金额" : "退款金额"} placeholder={cancelScope === "INVREFUND" ? "请输入入账金额" : "请输入退款金额"} />
            </CfgItem>
            <CfgItem alwaysActive name="pool_id" label={cancelScope === "INVREFUND" ? "入账账户" : "收款账户"} rules={[{ required: true, message: cancelScope === "INVREFUND" ? "请选择入账账户" : "请选择收款账户" }]}>
              <Select placeholder={cancelScope === "INVREFUND" ? "请选择入账账户" : "请选择收款账户"} options={cancelPools.map((pool) => ({ value: pool.id, label: pool.name }))} notFoundContent="暂无可用资金账户" />
            </CfgItem>
            <ResponsibleEmployeeSelect name="operator_user_ids" label={cancelScope === "INVREFUND" ? "入账操作人" : "退款操作人"} employees={cancelEmployees} className="order-cancel-employee" />
          </div>
        ) : null}
        <CfgItem hidden name="cancelled_on" label="取消日期" rules={[{ required: true, message: "请输入取消日期" }]} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
          <DateField />
        </CfgItem>
        <CfgItem name="reason" label="取消原因" rules={[{ required: true, message: "请输入取消原因" }]}>
          <Input.TextArea rows={3} placeholder="请输入退款及取消原因" />
        </CfgItem>
        {Number(refund) > 0 && (cancelInstallmentTarget || hasEvents) &&
          (cancelInstallmentTarget
            ? <EvidenceImagesField name="proof_images" title={scope === "INVREFUND" ? "退回凭证" : "退款凭证"} compactUpload />
            : <FundEvidenceField title={scope === "INVREFUND" ? "退回凭证" : "退款凭证"} amountField={amountKey} />)}
        </CancellationFields>
        </FieldConfigBoundary>
      </BusinessRegistrationModal>
  );
}
