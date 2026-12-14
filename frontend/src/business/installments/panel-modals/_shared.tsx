import { countCustomFields } from "@/shared/lib/formExtra";
import {
  CheckCircleOutlined, ExportOutlined, FieldTimeOutlined, PercentageOutlined,
  RollbackOutlined, SwapOutlined, WalletOutlined, WarningOutlined,
} from "@ant-design/icons";
import "@h5/business/installments/InstallmentActionModal.css";
import { BusinessRegistrationModal, BusinessActionModal, BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton } from "../../../shared/ui";
import { CustomFieldSections } from "../../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../../shared/forms/configurable-field/context";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useOpenVersion } from "../../../shared/hooks/useOpenVersion";
import { ResponsibleEmployeeSelect } from "../../../shared/forms/ResponsibleEmployeeSelect";
import type { FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import type { NormalizedError } from "../../../shared/api/client";
import type { Permission } from "../../../shared/state/session";
import type { ContractTableController } from "../useContractTableController";

export const Modal = BusinessActionModal;

const contractActions = {
  INSTPAY: { fieldCount: 5, icon: <WalletOutlined aria-hidden /> },
  INSTSETTLE: { fieldCount: 4, icon: <CheckCircleOutlined aria-hidden /> },
  INSTWAIVE: { fieldCount: 4, icon: <PercentageOutlined aria-hidden /> },
  INSTEXTEND: { fieldCount: 3, icon: <FieldTimeOutlined aria-hidden /> },
  INSTRECOVER: { fieldCount: 4, icon: <RollbackOutlined aria-hidden /> },
  INSTDELIVER: { fieldCount: 5, icon: <ExportOutlined aria-hidden /> },
  INSTCANCEL: { fieldCount: 5, icon: <SwapOutlined aria-hidden /> },
  INSTDEFAULT: { fieldCount: 2, icon: <WarningOutlined aria-hidden /> },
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
  const submitButton = (
    <PermissionButton
      permission={permission}
      type="primary"
      danger={danger}
      htmlType="submit"
      form={formId}
      loading={write.pending}
    >
      {submitLabel}
    </PermissionButton>
  );
  return (
    <BusinessRegistrationModal
      title={title}
      desktopPresentation={{ icon: contractActions[scope].icon, addCancel: true }}
      cancelText="取消"
      cancelButtonProps={{ disabled: write.pending }}
      fieldCount={contractActions[scope].fieldCount + customFieldCount}
      open={open}
      onCancel={onCancel}
      footer={mobile || !fieldConfig.ready ? null : submitButton}
      h5FooterAction={submitButton}
      h5Card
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
          <FieldConfigContext.Provider value={fieldConfig.config}>
          <SectionLabelsContext.Provider value={labels}>
            <FieldConfigStatus scope={scope} ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
            {fieldConfig.ready && registrationForm}
          </SectionLabelsContext.Provider>
          </FieldConfigContext.Provider>
        </>
      )}
    >
      {intro && <div className="ui-grid-full">{intro}</div>}
      <BusinessRegistrationSection title="操作信息">
      <BusinessRegistrationGroup>
        {children}
        <ResponsibleEmployeeSelect key={`${openVersion}:${title}`} name="operator_user_ids" label="操作人" employees={employees} />
      </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      <CustomFieldSections testIdSuffix={testIdSuffix} />
      {outro && <div className="ui-grid-full">{outro}</div>}
    </BusinessRegistrationModal>
  );
}
