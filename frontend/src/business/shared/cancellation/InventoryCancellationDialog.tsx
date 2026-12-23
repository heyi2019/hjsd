import { EvidenceImagesField } from "@/business/shared/forms/EvidenceImagesField";
import { countCustomFields } from "@/shared/lib/formExtra";
import { CreditCardOutlined, RollbackOutlined, StopOutlined } from "@ant-design/icons";
import type { FormInstance } from "antd/es/form";
import { useEffect, useRef, type ReactNode } from "react";
import { Form, Input } from "antd";
import type { Pool } from "../../../shared/api/types/finance";
import type { EmployeeOption } from "../../../shared/api/types/org";
import {
  AdaptiveFormGrid,
  BusinessRegistrationModal,
  BusinessRegistrationGroup,
  ErrorBanner,
  MoneyInput,
  Select,
} from "../../../shared/ui";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import { CancellationFields } from "@/business/shared/cancellation/CancellationFields";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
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
  proof_images?: string[];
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
  inventoryRefundDesign?: boolean;
  saleRefundLabel?: string;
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
  const focusCancel = () => {
    const dialog = noteRef.current?.closest(".ant-modal");
    dialog?.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-default")?.focus();
    dialog?.querySelector<HTMLButtonElement>(".compact-form-actions .ant-btn-default")?.focus({ preventScroll: true });
  };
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
  const mobile = useH5Viewport();
  const desktopRefund = !mobile && (props.inventoryRefundDesign || Boolean(props.saleRefundLabel));
  const refundHint = props.saleRefundLabel
    ? showPool ? "确认后，账号将回到库存，退款将从所选账户支出。" : "确认后，账号将回到库存。"
    : "取消后账号退出库存，原有资金收支仍计入利润。系统将同步关闭仍在上架的平台记录。";
  const customFieldCount = countCustomFields(fieldConfig.config);
  const fieldCount = 2 + Number(showPool) + Number(Boolean(props.employees)) + Number(Boolean(props.offsetEvents?.length)) + customFieldCount;
  return (
    <BusinessRegistrationModal desktopMinWidth={props.summary ? 900 : 720} fieldCount={fieldCount} wrapClassName={desktopRefund ? "inventory-void-modal inventory-refund-design registration-design" : "inventory-void-modal"}
      h5FormCards h5Sheet="adaptive" footer={mobile ? null : undefined}
      desktopPresentation={{
        icon: desktopRefund ? <RollbackOutlined aria-hidden /> : <StopOutlined aria-hidden />,
        hint: desktopRefund ? refundHint : undefined,
      }}
      title={props.title}
      open={props.open}
      okText={props.okText}
      cancelText="返回"
      afterOpenChange={(open) => { if (open) focusCancel(); }}
      confirmLoading={props.submitting}
      okButtonProps={{ danger: true }}
      onOk={() => props.form.submit()}
      onCancel={props.onCancel}
      formProps={{
        scope: props.scope,
        form: props.form,
        onFinish: props.onFinish,
        disabled: props.submitting,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={props.error ?? null} />
          {props.summary}
          {registrationForm}
        </>
      )}
    >
      {!desktopRefund && <div ref={noteRef} className="inventory-cancellation-note">{props.description}</div>}
      <FieldConfigBoundary scope={props.scope} state={fieldConfig} labels={labels} keepMounted>
        <CancellationFields title={desktopRefund ? <><CreditCardOutlined aria-hidden />退款信息</> : "退款信息"}
          headingAction={desktopRefund ? <div ref={noteRef} className="inventory-refund-limit">{props.saleRefundLabel ?? "剩余可退回"} <strong>¥{money(props.amount)}</strong></div> : undefined}
          customFieldCount={customFieldCount}
          permission={props.scope === "ORDERCANC" ? "order.cancel" : "inventory.cancel"}
          submitText={props.okText} pending={props.submitting}
          testIdSuffix={props.scope === "INVOID" ? "inv-void" : props.scope === "INVREFUND" ? "inv-refund" : "order-cancel"}>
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
        {showPool && Number(refundAmount) > 0 && <EvidenceImagesField name="proof_images"
          title={props.scope === "INVREFUND" ? "退回凭证" : "退款凭证"} wideUpload ocrAmountField="amount" />}
        </CancellationFields>
      </FieldConfigBoundary>
    </BusinessRegistrationModal>
  );
}
