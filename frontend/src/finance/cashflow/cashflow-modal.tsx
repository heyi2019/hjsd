import { Form, Input } from "antd";
import { useEffect, useState } from "react";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFieldSection } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { currentDevUser, normalizeError } from "../../shared/api/client";
import { useSession } from "../../shared/state/session";
import { requiredMoneyRules } from "../../shared/lib/validators";
import { BusinessActionModal, BusinessRegistrationForm, ErrorBanner, MoneyInput, Select as UiSelect } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { useKeyedAsyncAction } from "../../shared/hooks/useKeyedAsyncAction";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import dayjs from "dayjs";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { createOrderCashflow } from "./cashflow-service";
import { CashflowDetails } from "./CashflowDetails";
import type { CashflowFormValues, CashflowModalProps } from "./types";

export function CashflowModal({
  target,
  pools,
  users = [],
  showOperator = false,
  showDetails = false,
  onClose,
  onCreated,
}: CashflowModalProps) {
  const scope = "REFUND";
  const [form] = Form.useForm<CashflowFormValues>();
  const write = useKeyedAsyncAction("cashflow-create", String(target?.orderId ?? "closed"));
  const idempotency = useIdempotencyDraft();
  const submitting = write.pending;
  // 弹窗会复用表单；关闭或切换目标后，旧请求不能改动新的表单。
  const session = useRequestSession(target?.orderId);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const open = Boolean(target);
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = Object.values(fieldConfig.config).filter((field) => field.is_custom && field.is_active && (field.section ?? "EXTRA") === "EXTRA").length;
  const fieldCount = 4 + Number(showOperator) + customFieldCount;
  const modalWidth = fieldCount <= 10 ? 760 : fieldCount <= 15 ? 900 : fieldCount < 20 ? 1080 : 1200;
  const { username } = useSession();

  useEffect(() => {
    if (target?.orderId == null) return;
    form.resetFields();
    form.setFieldsValue({ direction: "OUT" });
    setError(null);
  }, [form, target?.orderId]);

  useEffect(() => {
    const active = pools.filter((pool) => pool.status === "ACTIVE");
    const choice = active.find((pool) => pool.is_default) ?? (active.length === 1 ? active[0] : undefined);
    if (target && form.getFieldValue("pool_id") == null && !form.isFieldTouched("pool_id") && choice) {
      form.setFieldValue("pool_id", choice.id);
    }
  }, [form, pools, target]);

  useEffect(() => {
    if (!open || !users.length) return;
    const currentValue = form.getFieldValue("operator_user_ids");
    const isEmpty = currentValue == null || (Array.isArray(currentValue) && currentValue.length === 0);
    const devUsername = import.meta.env.DEV ? currentDevUser() : undefined;
    const currentEmployeeId = users.find((employee) => employee.is_active && employee.username === username)?.id
      ?? (devUsername ? users.find((employee) => employee.is_active && employee.username === devUsername)?.id : undefined);
    if (isEmpty && currentEmployeeId !== undefined) form.setFieldValue("operator_user_ids", [currentEmployeeId]);
  }, [form, open, target?.orderId, username, users]);

  const submit = async (values: CashflowFormValues) => {
    if (!target) return;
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

  return (
    <BusinessActionModal
      mobileCard
      title={target ? `资金收支 · ${target.orderNo}` : "资金收支"}
      wrapClassName="cashflow-modal"
      width={modalWidth}
      fieldCount={fieldCount}
      open={open}
      confirmLoading={submitting}
      okText="保存"
      onCancel={close}
      onOk={() => void form.submit()}
    >
      <ErrorBanner error={error} />
      <BusinessRegistrationForm
        layout="horizontal"
        labelAlign="left"
        labelCol={{ flex: "84px" }}
        wrapperCol={{ flex: "auto" }}
        scope={scope}
        form={form}
        disabled={submitting}
        onFinish={submit}
      >
        <FieldConfigContext.Provider value={fieldConfig.config}><SectionLabelsContext.Provider value={labels}>
          <FieldConfigStatus scope={scope} ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
          <div className="cashflow-form-grid">
          <CfgItem name="direction" label="资金流向" rules={[{ required: true, message: "请选择资金流向" }]}>
            <UiSelect
              aria-label="资金流向"
              options={[{ value: "IN", label: "收入" }, { value: "OUT", label: "支出" }]}
            />
          </CfgItem>
          {showOperator ? <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={users} /> : null}
          <CfgItem name="amount" label="金额" rules={requiredMoneyRules("金额")}>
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
          <CfgItem className="cashflow-form-note" name="note" label="收支备注" rules={[{ required: true, message: "请输入收支备注" }]}>
            <Input.TextArea rows={2} placeholder="请输入收支备注" />
          </CfgItem>
          </div>
          <CustomFieldSection testIdSuffix={`cashflow-${scope.toLowerCase()}`} />
        </SectionLabelsContext.Provider></FieldConfigContext.Provider>
      </BusinessRegistrationForm>
      {showDetails && target ? <CashflowDetails orderId={target.orderId} scope="manual" users={users} onChanged={() => onCreated(target)} /> : null}
    </BusinessActionModal>
  );
}
