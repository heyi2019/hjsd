import { ConditionValuesContext } from "@/shared/forms/configurable-field/rules";
import { RegistrationSummary } from "@/shared/ui/modals/desktop/RegistrationSummary";
import { EvidenceImagesField } from "../../shared/forms/EvidenceImagesField";
import "@/shared/ui/modals/RegistrationDesign.css";
import { countCustomFields } from "@/shared/lib/formExtra";
import {
  CheckCircleOutlined, ExportOutlined, FieldTimeOutlined, InfoCircleOutlined, PercentageOutlined,
  RollbackOutlined, SwapOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";
import "./InstallmentActionModal.css";
import "@h5/business/installments/InstallmentActionModal.css";
import {
  BusinessRegistrationModal, BusinessActionModal, BusinessRegistrationGroup, BusinessRegistrationSection,
  DateField, dateValueFromEvent, dateValueProps, ErrorBanner, InlineError, MoneyText, PermissionButton,
} from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import type { FormInstance } from "antd";
import { useId, type ComponentProps, type ReactNode } from "react";
import { CfgItem } from "../../../shared/forms/configurable-field/items";
import type { Permission } from "../../../shared/state/session";
import type { ContractModalController } from "./InstallmentModals";

export const Modal = BusinessActionModal;

const contractActions = {
  INSTPAY: { section: "收款信息", fieldCount: 5, icon: <WalletOutlined aria-hidden /> },
  INSTSETTLE: { section: "结清信息", fieldCount: 4, icon: <CheckCircleOutlined aria-hidden /> },
  INSTWAIVE: { section: "减免信息", fieldCount: 4, icon: <PercentageOutlined aria-hidden /> },
  INSTEXTEND: { section: "延期信息", fieldCount: 3, icon: <FieldTimeOutlined aria-hidden /> },
  INSTRECOVER: { section: "回收信息", fieldCount: 4, icon: <RollbackOutlined aria-hidden /> },
  INSTDELIVER: { section: "交付信息", fieldCount: 6, icon: <ExportOutlined aria-hidden /> },
  INSTCANCEL: { section: "退款信息", fieldCount: 5, icon: <SwapOutlined aria-hidden /> },
  INSTDEFAULT: { section: "违约信息", fieldCount: 2, icon: <WarningOutlined aria-hidden /> },
};

type ActionDateProps = Omit<ComponentProps<typeof CfgItem>, "children"> & Pick<ComponentProps<typeof DateField>, "disabledDate">;

export function ActionDate({ disabledDate, ...props }: ActionDateProps) {
  return (
    <CfgItem {...props} getValueFromEvent={dateValueFromEvent} getValueProps={dateValueProps}>
      <DateField disabledDate={disabledDate} />
    </CfgItem>
  );
}

export interface InstallmentActionModalProps {
  title: string;
  open: boolean;
  controller: ContractModalController;
  scope: keyof typeof contractActions;
  periodNumber?: number;
  form: FormInstance;
  onFinish: (values: Record<string, unknown>) => void;
  permission: Permission;
  submitLabel: string;
  danger?: boolean;
  intro?: ReactNode;
  outro?: ReactNode;
  /** 换绑凭证在手机上独立成卡，最后一个分区承接提交按钮。 */
  proof?: { name: string; title: string; required?: boolean; desktopInChildren?: boolean };
  testIdSuffix: string;
  contract?: import("../../../shared/api/types/installments").Installment | null;
  children?: ReactNode;
}

/** 分期操作共用登记弹窗，字段配置就绪后再挂载表单。 */
export function InstallmentActionModal({
  title,
  open,
  controller,
  scope,
  periodNumber,
  form,
  onFinish,
  permission,
  submitLabel,
  danger,
  intro,
  outro,
  proof,
  testIdSuffix,
  children,
  contract,
}: InstallmentActionModalProps) {
  const { employees, modal: { write, close: onCancel } } = controller;
  const mobile = useH5Viewport();
  const formId = useId();
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const action = contractActions[scope];
  const polished = ["INSTPAY", "INSTSETTLE", "INSTDELIVER", "INSTCANCEL"].includes(scope) && !mobile;
  const compactDefault = !mobile && scope === "INSTDEFAULT" && !customFieldCount;
  const desktopAction = !mobile && ["INSTPAY", "INSTSETTLE", "INSTDELIVER", "INSTDEFAULT", "INSTRECOVER"].includes(scope);
  const submitButton = (
    <PermissionButton
      permission={permission}
      type="primary"
      danger={danger}
      className={mobile ? "h5-form-submit" : undefined}
      htmlType="submit"
      form={formId}
      loading={write.pending}
    >
      {submitLabel}
    </PermissionButton>
  );
  const inlineSubmit = mobile && submitButton;
  const showProof = proof && (proof.required || fieldConfig.config[proof.name]?.is_active !== false);
  const sectionSubmit = !customFieldCount && inlineSubmit;
  return (
    <BusinessRegistrationModal
      title={title}
      desktopMinWidth={compactDefault ? 520 : 900}
      centered={compactDefault}
      h5Sheet={scope === "INSTDELIVER" ? false : "adaptive"}
      desktopPresentation={{
        icon: action.icon,
        addCancel: true,
        maximize: polished,
      }}
      cancelText="取消"
      cancelButtonProps={{ disabled: write.pending }}
      fieldCount={action.fieldCount + customFieldCount}
      open={open}
      onCancel={onCancel}
      footer={mobile || !fieldConfig.ready ? null : <>
        {(intro || outro) && <span className="desktop-form-dialog__hint">{intro}{outro}</span>}
        {submitButton}
      </>}
      h5FormCards
      wrapClassName={mobile ? "h5-installment-action" : [
        "installment-action-modal registration-design",
        polished && "registration-design--polished installment-payment-modal",
        desktopAction && "contract-action",
        compactDefault && "contract-default",
      ].filter(Boolean).join(" ")}
      formProps={{
        id: formId,
        name: formId,
        scope,
        form,
        initialValues: controller.initial,
        disabled: write.pending,
        onFinish: values => {
          const operationDates: Partial<Record<InstallmentActionModalProps["scope"], string>> = {
            INSTPAY: "paid_on", INSTSETTLE: "paid_on", INSTWAIVE: "waived_on",
            INSTRECOVER: "occurred_on", INSTDELIVER: "delivered_on", INSTCANCEL: "cancelled_on",
          };
          const operationDate = operationDates[scope];
          onFinish(operationDate ? { ...values, [operationDate]: form.getFieldValue(operationDate) } : values);
        },
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          <ErrorBanner
            error={controller.employeeError ? { ...controller.employeeError, message: `员工目录加载失败：${controller.employeeError.message}` } : null}
            retrying={controller.employeesLoading}
            onRetry={() => { void controller.reloadEmployees().catch(() => undefined); }}
          />
          {!mobile && contract && <RegistrationSummary label="分期合约摘要" items={[
            (!contract.inst_no || !title.endsWith(` · ${contract.inst_no}`)) && { label: "合约编号", icon: "number", value: contract.inst_no },
            { label: "客户", icon: "person", value: contract.order.party_name || "未关联" },
            { label: "已收金额", icon: "cost", value: <MoneyText yuan value={contract.paid_amount} /> },
            { label: "剩余应收", icon: "balance", value: <MoneyText yuan value={contract.remaining_receivable} />, emphasis: true },
          ]} />}
          <FieldConfigBoundary scope={scope} state={fieldConfig} labels={labels}>
            <ConditionValuesContext.Provider value={periodNumber == null ? undefined : { period_no: periodNumber }}>
              {registrationForm}
            </ConditionValuesContext.Provider>
          </FieldConfigBoundary>
        </>
      )}
    >
      {mobile && (intro || outro) && (
        <div className="h5-installment-hint" data-danger={danger || undefined}>
          {danger ? <WarningOutlined aria-hidden /> : <InfoCircleOutlined aria-hidden />}
          <div>{intro}{outro}</div>
        </div>
      )}

      <BusinessRegistrationSection className="registration-design-fields" title={mobile ? action.section : <>{action.icon}{action.section}</>} h5Icon={action.icon}
        h5Submit={!showProof && sectionSubmit}>
        {/* 重新发起同一合约的操作也要重新带出默认收款账户和操作人。 */}
        <BusinessRegistrationGroup>
          {children}
          <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} />
          {!mobile && proof && !proof.desktopInChildren && <EvidenceImagesField {...proof} compactUpload />}
        </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      {mobile && showProof && <EvidenceImagesField {...proof} h5Submit={sectionSubmit} />}
      <CustomFieldSections testIdSuffix={testIdSuffix} afterFields={inlineSubmit} />

    </BusinessRegistrationModal>
  );
}
