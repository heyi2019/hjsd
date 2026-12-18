import { TransactionOutlined } from "@ant-design/icons";
import { countCustomFields } from "@/shared/lib/formExtra";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/finance/cashflow/H5CashflowModal.css";
import { Form, Input, Radio } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { useModalDiscard } from "../../shared/ui/modals/useModalDiscard";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { normalizeError } from "../../shared/api/client";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, MoneyInput, PermissionButton, Select as UiSelect } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { useKeyedAsyncAction } from "../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import dayjs from "dayjs";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { createOrderCashflow } from "./cashflow-service";
import { useCashflowDefaults } from "./useCashflowDefaults";
import { CashflowDetails } from "./CashflowDetails";
import type { CashflowFormValues, CashflowModalProps } from "./types";

export function CashflowModal({
  target,
  pools,
  users = [],
  showOperator = false,
  showDetails = false,
  summary,
  onClose,
  onCreated,
}: CashflowModalProps) {
  const mobile = useH5Viewport();
  const scope = "REFUND";
  const [form] = Form.useForm<CashflowFormValues>();
  const write = useKeyedAsyncAction("cashflow-create", String(target?.orderId ?? "closed"));
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  const [detailSaving, setDetailSaving] = useState(false);
  const [detailDirty, setDetailDirty] = useState(false);
  const entryDirty = useRef(false);
  useLayoutEffect(() => { entryDirty.current = false; }, [target?.orderId]);
  // 弹窗会复用表单；关闭或切换目标后，旧请求不能改动新的表单。
  const session = useRequestSession(target?.orderId);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const open = Boolean(target);
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config, "EXTRA");
  const fieldCount = 4 + Number(showOperator) + customFieldCount;
  useCashflowDefaults({ form, target, pools, users, setError });

  const submit = async (values: CashflowFormValues) => {
    if (!target || !fieldConfig.ready || detailDirty || detailSaving) return;
    const submittedTarget = target;
    const submittedSession = session.current();
    await write.run(async () => {
      setError(null);
      try {
        const draft = idempotency.get(submittedSession);
        await createOrderCashflow(submittedTarget.orderId, values, draft.key, dayjs(draft.startedAt).format("YYYY-MM-DD"));
        const isCurrent = session.isCurrent(submittedSession);
        appMessage.success(isCurrent ? "资金收支已登记" : `${submittedTarget.orderNo} 资金收支已登记`);
        if (isCurrent) {
          form.resetFields();
          close();
        }
        void Promise.resolve()
          .then(() => onCreated(submittedTarget))
          .catch(() => appMessage.warning("资金收支已登记，但刷新失败，请手动刷新"));
      } catch (cause) {
        const normalized = normalizeError(cause);
        const isCurrent = session.isCurrent(submittedSession);
        if (isCurrent) setError(normalized);
        appMessage.error(isCurrent ? normalized.message : `${submittedTarget.orderNo}：${normalized.message}`);
      }
    });
  };

  const close = () => {
    session.invalidate();
    onClose();
  };

  const busy = submitting || detailSaving;
  const { requestClose, confirmation } = useModalDiscard(open, busy, close,
    () => entryDirty.current || detailDirty, target?.orderId);

  const directions = [{ value: "IN", label: "收入" }, { value: "OUT", label: "支出" }];
  const submitLabel = detailDirty ? "请先保存或取消明细" : "保存";
  const submitDisabled = !fieldConfig.ready || detailDirty || detailSaving;
  const inlineSubmit = mobile && (
    <PermissionButton permission="order.event.post" type="primary" className="h5-form-submit" loading={submitting} disabled={submitDisabled} onClick={() => form.submit()}>
      {submitLabel}
    </PermissionButton>
  );
  const dialog = (
    <BusinessRegistrationModal
      ownDiscardCheck
      h5FormCards
      h5Sheet="adaptive"
      desktopPresentation={{ icon: <TransactionOutlined aria-hidden />, addCancel: true }}
      title={!mobile && target ? `资金收支 · ${target.orderNo}` : "资金收支"}
      wrapClassName="cashflow-modal"
      desktopMinWidth={summary ? 900 : 720}
      fieldCount={fieldCount}
      open={open}
      confirmLoading={submitting}
      cancelText="取消"
      cancelButtonProps={{ disabled: busy }}
      closable={!busy}
      footer={mobile ? null : (_, { OkBtn }) => <OkBtn />}
      okButtonProps={{ disabled: submitDisabled }}
      okText={submitLabel}
      onCancel={requestClose}
      onOk={() => void form.submit()}
      formProps={{
        onValuesChange: () => { entryDirty.current = true; },
        scope,
        form,
        disabled: submitting,
        onFinish: submit,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={error} />
          {summary}
          {registrationForm}
          {showDetails && target ? <CashflowDetails orderId={target.orderId} scope="manual" users={users}
            editDisabled={submitting} onBusyChange={setDetailSaving} onDirtyChange={setDetailDirty}
            onChanged={() => onCreated(target)} /> : null}
        </>
      )}
    >
      <FieldConfigBoundary scope={scope} state={fieldConfig} labels={labels} keepMounted>
        <BusinessRegistrationSection title="收支信息" h5Icon={<TransactionOutlined />} h5Submit={!customFieldCount && inlineSubmit}>
        <CfgItem name="direction" label="资金流向" rules={[{ required: true, message: "请选择资金流向" }]}>
          {mobile
            ? <Radio.Group aria-label="资金流向" className="h5-form-choice" optionType="button" options={directions} />
            : <UiSelect aria-label="资金流向" options={directions} />}
        </CfgItem>
        {showOperator ? <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={users} /> : null}
        <CfgItem name="amount" label="金额" rules={requiredPositiveMoneyRules("金额")}>
          <MoneyInput placeholder="请输入资金金额" />
        </CfgItem>
        <CfgItem name="pool_id" fixedLabel="资金账户" rules={[{ required: true, message: "请选择资金账户" }]}>
          <UiSelect
            aria-label="资金账户"
            placeholder="请选择这笔收支的资金账户"
            options={pools.map((pool) => ({ value: pool.id, label: pool.name }))}
            notFoundContent="暂无可用资金账户"
          />
        </CfgItem>
        <CfgItem className="business-registration-section__field--full" name="note" label="收支备注" rules={[{ required: true, message: "请输入收支备注" }]}>
          <Input placeholder="请输入收支备注" />
        </CfgItem>
        </BusinessRegistrationSection>
        <CustomFieldSection testIdSuffix={`cashflow-${scope.toLowerCase()}`} afterFields={inlineSubmit} />
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
  );
  return <>{dialog}{confirmation}</>;
}
