import "@h5/business/installments/InstallmentActionModal.css";
import { BusinessActionModal, BusinessRegistrationForm, BusinessRegistrationGroup, BusinessRegistrationSection, ErrorBanner, InlineError, PermissionButton } from "../../../shared/ui";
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

const contractActionScopes = new Set(["INSTPAY", "INSTSETTLE", "INSTWAIVE", "INSTEXTEND", "INSTRECOVER", "INSTDELIVER", "INSTCANCEL", "INSTDEFAULT"]);
const actionFieldCounts: Record<string, number> = {
  INSTPAY: 5,
  INSTSETTLE: 4,
  INSTWAIVE: 4,
  INSTEXTEND: 3,
  INSTRECOVER: 4,
  INSTDELIVER: 5,
  INSTCANCEL: 5,
  INSTDEFAULT: 2,
};

export type WriteState = { error: NormalizedError | null; pending: boolean };

export interface InstallmentActionModalProps {
  title: string;
  open: boolean;
  onCancel: () => void;
  scope: string;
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

/**
 * 分期动作 Modal 的共用骨架：Modal + InlineError + FieldConfigScope + BusinessRegistrationForm
 * 的布局属性完全一致，差异（标题/字段/文案/权限/危险态/testIdSuffix）通过 props 与 children 表达。
 */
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
  const customFieldCount = Object.values(fieldConfig.config).filter((field) => field.is_custom && field.is_active).length;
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
    <Modal
      title={title}
      fieldCount={(actionFieldCounts[scope] ?? 0) + customFieldCount}
      open={open}
      onCancel={onCancel}
      footer={null}
      h5FooterAction={submitButton}
      h5Card={contractActionScopes.has(scope)}
      wrapClassName={mobile && contractActionScopes.has(scope) ? "h5-installment-action" : undefined}
    >
      <InlineError error={write.error} />
      <ErrorBanner
        error={employeeDirectory.employeeError ? { ...employeeDirectory.employeeError, message: `员工目录加载失败：${employeeDirectory.employeeError.message}` } : null}
        retrying={employeeDirectory.employeesLoading}
        onRetry={() => { void employeeDirectory.reloadEmployees().catch(() => undefined); }}
      />
      <FieldConfigContext.Provider value={fieldConfig.config}>
      <SectionLabelsContext.Provider value={labels}>
        <FieldConfigStatus scope={scope} ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
        {fieldConfig.ready && (
        <BusinessRegistrationForm
          id={formId}
          name={formId}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }}
          scope={scope}
          form={form}
          disabled={write.pending}
          onFinish={onFinish}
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
          {!mobile && submitButton}
        </BusinessRegistrationForm>
        )}
      </SectionLabelsContext.Provider>
      </FieldConfigContext.Provider>
    </Modal>
  );
}
