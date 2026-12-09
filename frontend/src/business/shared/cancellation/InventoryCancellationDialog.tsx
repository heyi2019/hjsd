import type { FormInstance } from "antd/es/form";
import { useEffect, useRef, type ReactNode } from "react";
import { Form, Input } from "antd";
import type { Pool } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import {
  AdaptiveFormGrid,
  BusinessActionModal,
  BusinessRegistrationForm,
  BusinessRegistrationGroup,
  BusinessRegistrationSection,
  ErrorBanner,
  MoneyInput,
  Select,
} from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { money } from "../../../shared/lib/format";
import { compareMoney } from "../../../shared/lib/money";
import { moneyRules } from "../../../shared/lib/validators";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import "./InventoryCancellationDialog.css";

export type InventoryCancellationOffset = {
  value: number;
  label: string;
  remaining: string;
  pool_id?: number;
};

export type InventoryCancellationValues = {
  amount: string;
  pool_id: number;
  reason: string;
  form_extra?: Record<string, unknown>;
};

/**
 * 切换冲销流水后的字段回填（纯函数，供组件与单测共用）。
 * - 金额取新流水剩余；
 * - 资金账户无条件回填：新流水无池时清空，不能残留上一笔的账户（#19）；
 * - 操作人属本次冲销动作，重置为默认值；未给默认值则清空，由写路径兜底按当前会话解析。
 */
export function applyOffsetEventSelection(
  setFieldValue: (name: string, value: unknown) => void,
  target: { remaining: string; pool_id?: number } | undefined,
  defaultOperatorUserIds?: number[],
): void {
  if (!target) return;
  setFieldValue("amount", target.remaining);
  setFieldValue("pool_id", target.pool_id ?? undefined);
  setFieldValue("operator_user_ids", defaultOperatorUserIds ?? undefined);
}

export function InventoryCancellationDialog<T extends InventoryCancellationValues>(props: {
  open: boolean;
  title: string;
  amount: string;
  pools: Pool[];
  originalPoolId?: number | null;
  employees?: EmployeeOption[];
  offsetEvents?: InventoryCancellationOffset[];
  /** 切换冲销流水时操作人重置到此默认值；未传则清空，由写路径兜底解析当前员工。 */
  defaultOperatorUserIds?: number[];
  form: FormInstance<T>;
  scope: "INVOID" | "INVREFUND" | "ORDERCANC";
  description: ReactNode;
  summary?: ReactNode;
  okText: string;
  amountLabel?: string;
  accountLabel?: string;
  submitting?: boolean;
  error?: { message: string; code?: string } | null;
  allowZeroRefund?: boolean;
  onCancel: () => void;
  onFinish: (values: T) => void | Promise<void>;
}) {
  const noteRef = useRef<HTMLDivElement>(null);
  const focusCancel = () => noteRef.current?.closest(".ant-modal")?.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-default")?.focus();
  useEffect(() => {
    if (!props.open) return undefined;
    const timer = window.setTimeout(focusCancel, 0);
    return () => window.clearTimeout(timer);
  }, [props.open]);
  const refundAmount = Form.useWatch("amount", props.form);
  const amountLabel = props.amountLabel ?? "退回金额";
  const accountLabel = props.accountLabel ?? "收款账户";
  const offsetLabel = props.scope === "INVREFUND" ? "入库流水" : "售出流水";
  const operatorLabel = props.scope === "INVREFUND" ? "入账操作人" : "退款操作人";
  const fieldConfig = useOrderFormConfig(props.open ? props.scope : undefined);
  const { labels } = useOrderFormSectionLabels(props.open ? props.scope : undefined);
  const showPool = !props.allowZeroRefund || Number(refundAmount) > 0;
  const customFieldCount = Object.values(fieldConfig.config).filter((field) => field.is_custom && field.is_active).length;
  const fieldCount = 2 + Number(showPool) + Number(Boolean(props.employees)) + Number(Boolean(props.offsetEvents?.length)) + customFieldCount;
  const width = fieldCount <= 10 ? (props.summary ? 900 : 720) : fieldCount <= 15 ? 900 : fieldCount < 20 ? 1080 : 1200;
  return (
    <BusinessActionModal width={width} fieldCount={fieldCount} wrapClassName="inventory-void-modal"
      title={props.title}
      open={props.open}
      okText={props.okText}
      cancelText="返回"
      afterOpenChange={(open) => { if (open) focusCancel(); }}
      confirmLoading={props.submitting}
      okButtonProps={{ danger: true }}
      onOk={() => props.form.submit()}
      onCancel={props.onCancel}
    >
      <ErrorBanner error={props.error ?? null} />
      {props.summary}
      <BusinessRegistrationForm
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }} scope={props.scope} form={props.form} onFinish={props.onFinish} disabled={props.submitting}>
        <div ref={noteRef} className="inventory-cancellation-note">{props.description}</div>
        <FieldConfigContext.Provider value={fieldConfig.config}><SectionLabelsContext.Provider value={labels}>
          <FieldConfigStatus scope={props.scope} ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
          <BusinessRegistrationSection title="退款信息">
            <BusinessRegistrationGroup>
              <AdaptiveFormGrid className="inventory-void-fields">
                {props.offsetEvents?.length ? (
                  <CfgItem
                    alwaysActive
                    name="offset_event_id"
                    label={offsetLabel}
                    fixedLabel={offsetLabel}
                    rules={[{ required: true, message: `请选择${offsetLabel}` }]}
                  >
                    <Select
                      placeholder={`请选择${offsetLabel}`}
                      options={props.offsetEvents.map((event) => ({ value: event.value, label: event.label }))}
                      onChange={(value: number) => {
                        const target = props.offsetEvents?.find((event) => event.value === value);
                        applyOffsetEventSelection(
                          props.form.setFieldValue as (name: string, value: unknown) => void,
                          target,
                          props.defaultOperatorUserIds,
                        );
                      }}
                    />
                  </CfgItem>
                ) : null}
                <CfgItem
                  alwaysActive
                  name="amount"
                  label={amountLabel}
                  fixedLabel={amountLabel}
                  initialValue={props.amount}
                  rules={[
                    { required: true, message: `请输入${amountLabel}` },
                    ...moneyRules(amountLabel),
                    { validator: async (_, value) => {
                      const amount = String(value ?? "");
                      const positive = compareMoney(amount, "0");
                      const comparison = compareMoney(amount, props.amount);
                      if (positive === null || (props.allowZeroRefund ? positive < 0 : positive <= 0) || comparison === null) throw new Error(`请输入${props.allowZeroRefund ? "不小于" : "大于"} 0 的${amountLabel}`);
                      if (comparison > 0) throw new Error(`${amountLabel}不能超过 ¥${money(props.amount)}`);
                    } },
                  ]}
                >
                  <MoneyInput aria-label={amountLabel} placeholder={`请输入${amountLabel}`} />
                </CfgItem>
                {showPool && <CfgItem alwaysActive name="pool_id" label={accountLabel} fixedLabel={accountLabel} rules={[
                  { required: true, message: `请选择${accountLabel}` },
                  { validator: async (_, value) => {
                    if (value != null && props.originalPoolId != null && Number(value) !== props.originalPoolId) {
                      throw new Error("退款必须使用原交易的资金账户");
                    }
                  } },
                ]}>
                  <Select placeholder={`请选择${accountLabel}`} options={props.pools.map((pool) => ({ value: pool.id, label: pool.name }))} notFoundContent={`暂无可用${accountLabel}`} />
                </CfgItem>}
                {props.employees ? <ResponsibleEmployeeSelect name="operator_user_ids" label={operatorLabel} employees={props.employees} className="order-cancel-employee" /> : null}
              </AdaptiveFormGrid>
            </BusinessRegistrationGroup>
          <CfgItem className="business-registration-section__field--full" alwaysActive name="reason" label="取消原因" fixedLabel="取消原因" rules={[{ required: true, whitespace: true, message: "请填写取消原因" }]}>
            <Input.TextArea aria-label="取消原因" rows={3} placeholder="请输入取消原因" />
          </CfgItem>
          </BusinessRegistrationSection>
          <CustomFieldSections testIdSuffix={props.scope === "INVOID" ? "inv-void" : props.scope === "INVREFUND" ? "inv-refund" : "order-cancel"} />
        </SectionLabelsContext.Provider></FieldConfigContext.Provider>
      </BusinessRegistrationForm>
    </BusinessActionModal>
  );
}
