import { countCustomFields } from "@/shared/lib/formExtra";
import {
  CheckCircleOutlined, ExportOutlined, FieldTimeOutlined, InfoCircleOutlined, PercentageOutlined,
  RollbackOutlined, SwapOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";
import "@h5/business/installments/InstallmentActionModal.css";
import { BusinessRegistrationModal, BusinessActionModal, BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useOpenVersion } from "../../../shared/hooks/useOpenVersion";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import type { FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import type { NormalizedError } from "../../../shared/api/client";
import type { Permission } from "../../../shared/state/session";
import type { ContractTableController } from "../contracts/useContractTableController";

export const Modal = BusinessActionModal;

const contractActions = {
  INSTPAY: { section: "收款信息", fieldCount: 5, icon: <WalletOutlined aria-hidden /> },
  INSTSETTLE: { section: "结清信息", fieldCount: 4, icon: <CheckCircleOutlined aria-hidden /> },
  INSTWAIVE: { section: "减免信息", fieldCount: 4, icon: <PercentageOutlined aria-hidden /> },
  INSTEXTEND: { section: "展期信息", fieldCount: 3, icon: <FieldTimeOutlined aria-hidden /> },
  INSTRECOVER: { section: "回收信息", fieldCount: 4, icon: <RollbackOutlined aria-hidden /> },
  INSTDELIVER: { section: "交付信息", fieldCount: 6, icon: <ExportOutlined aria-hidden /> },
  INSTCANCEL: { section: "退款信息", fieldCount: 5, icon: <SwapOutlined aria-hidden /> },
  INSTDEFAULT: { section: "违约信息", fieldCount: 2, icon: <WarningOutlined aria-hidden /> },
};

export type WriteState = { error: NormalizedError | null; pending: boolean };

export interface InstallmentActionModalProps {
  title: string;
  open: boolean;
  onCancel: () => void;
  scope: keyof typeof contractActions;
  form: FormInstance;
  onFinish: (values: Record<string, unknown>) => void;
  write: WriteState;
  permission: Permission;
  submitLabel: string;
  danger?: boolean;
  intro?: ReactNode;
  outro?: ReactNode;
  /** 换绑凭证在手机上独立成卡，最后一个分区承接提交按钮。 */
  h5Proof?: (submit: ReactNode) => ReactNode;
  testIdSuffix: string;
  employees: ContractTableController["employees"];
  employeeDirectory: Pick<ContractTableController, "employeeError" | "employeesLoading" | "reloadEmployees">;
  children?: ReactNode;
}

/** 分期操作共用登记弹窗，字段配置就绪后再挂载表单。 */
export function InstallmentActionModal({
  title,
  open,
  onCancel,
  scope,
  form,
  onFinish,
  write,
  permission,
  submitLabel,
  danger,
  intro,
  outro,
  h5Proof,
  testIdSuffix,
  employees,
  employeeDirectory,
  children,
}: InstallmentActionModalProps) {
  const openVersion = useOpenVersion(open);
  const mobile = useH5Viewport();
  const formId = useId();
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const action = contractActions[scope];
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
  const sectionSubmit = !customFieldCount && inlineSubmit;
  return (
    <BusinessRegistrationModal
      title={title}
      h5Sheet={scope === "INSTDELIVER" ? false : "adaptive"}
      desktopPresentation={{ icon: action.icon, addCancel: true }}
      cancelText="取消"
      cancelButtonProps={{ disabled: write.pending }}
      fieldCount={action.fieldCount + customFieldCount}
      open={open}
      onCancel={onCancel}
      footer={mobile || !fieldConfig.ready ? null : submitButton}
      h5FormCards
      wrapClassName={mobile ? "h5-installment-action" : "installment-action-modal"}
      formProps={{
        id: formId,
        name: formId,
        scope,
        form,
        disabled: write.pending,
        onFinish,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          <ErrorBanner
            error={employeeDirectory.employeeError ? { ...employeeDirectory.employeeError, message: `员工目录加载失败：${employeeDirectory.employeeError.message}` } : null}
            retrying={employeeDirectory.employeesLoading}
            onRetry={() => { void employeeDirectory.reloadEmployees().catch(() => undefined); }}
          />
          <FieldConfigBoundary scope={scope} state={fieldConfig} labels={labels}>
            {registrationForm}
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
      {!mobile && intro && <div className="ui-grid-full">{intro}</div>}
      <BusinessRegistrationSection title={mobile ? action.section : "操作信息"} h5Icon={action.icon}
        h5Submit={!h5Proof && sectionSubmit}>
        <BusinessRegistrationGroup>
          {children}
          <ResponsibleEmployeeSelect key={`${openVersion}:${title}`} name="operator_user_ids" label="操作人" employees={employees} />
        </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      {mobile && h5Proof?.(sectionSubmit)}
      <CustomFieldSections testIdSuffix={testIdSuffix} afterFields={inlineSubmit} />
      {!mobile && outro && <div className="ui-grid-full">{outro}</div>}
    </BusinessRegistrationModal>
  );
}
