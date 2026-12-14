import { AuditOutlined, CheckCircleOutlined, MinusCircleOutlined, SafetyCertificateOutlined, SwapOutlined, UnlockOutlined, WalletOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { countCustomFields } from "@/shared/lib/formExtra";
import { Button, type FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import { useOpenVersion } from "../../shared/hooks/useOpenVersion";
import { BusinessRegistrationModal, BusinessRegistrationGroup, BusinessRegistrationSection, InlineError, PermissionButton } from "../../shared/ui";
import type { NormalizedError } from "../../shared/api/client";
import type { Permission } from "../../shared/state/session";
import type { EmployeeOption } from "../../shared/api/types/org";
import type { Pool } from "../../shared/api/types/finance";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigContext, FieldConfigStatus, SectionLabelsContext, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { EmployeeDirectoryError } from "../EmployeeDirectoryError";

type WriteState = { error: NormalizedError | null; pending: boolean; isPending: () => boolean };

const FUND_ACTION_ICONS: Record<string, ReactNode> = {
  FUNDTRANSFER: <SwapOutlined aria-hidden />,
  FUNDDEPOSIT: <SafetyCertificateOutlined aria-hidden />,
  FUNDRELEASE: <UnlockOutlined aria-hidden />,
  FUNDLOSS: <MinusCircleOutlined aria-hidden />,
  FUNDRECON: <AuditOutlined aria-hidden />,
  FUNDCLEAR: <CheckCircleOutlined aria-hidden />,
};

/** 资金账户下拉选项只展示名称；编号仍由后端按选中 id 绑定。 */
export function poolOptions(pools: Pool[]) {
  return pools.map((pool) => ({ value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" }));
}
interface FundsActionModalProps {
  title: string;
  fieldCount: number;
  wrapClassName?: string;
  open: boolean;
  onCancel: () => void;
  scope: string;
  form: FormInstance;
  onFinish: (values: Record<string, unknown>) => void;
  initialValues?: Record<string, unknown>;
  write: WriteState;
  permission: Permission;
  submitLabel: string;
  submitDisabled?: boolean;
  danger?: boolean;
  /** 错误提示之后、表单之前的说明（押金释放/损失/取消的风险提示）。 */
  intro?: ReactNode;
  children: ReactNode;
  employees?: EmployeeOption[];
  employeesReady: boolean;
  employeeError?: unknown;
  reloadEmployees?: () => Promise<unknown>;
  showOperator?: boolean;
  accounts?: { ready: boolean; pools: Pool[]; fields: string[] };
  compactActions?: boolean;
}

/** 资金登记共用弹窗，在表单外展示错误与字段配置状态，在表单内追加操作人和自定义字段。 */
export function FundsActionModal({
  title,
  fieldCount,
  wrapClassName,
  open,
  onCancel,
  scope,
  form,
  onFinish,
  initialValues,
  write,
  permission,
  submitLabel,
  submitDisabled,
  danger,
  intro,
  children,
  employees = [],
  employeesReady,
  employeeError,
  reloadEmployees,
  showOperator = false,
  accounts,
  compactActions = false,
}: FundsActionModalProps) {
  const mobile = useH5Viewport();
  const formId = `finance-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const openVersion = useOpenVersion(open);
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const submitButton = <PermissionButton
    permission={permission} type="primary" danger={danger} htmlType="submit" form={mobile ? undefined : formId}
    loading={write.pending} disabled={submitDisabled || (showOperator && !employeesReady) || Boolean(accounts && !accounts.ready)}
  >{submitLabel}</PermissionButton>;
  return (
    <BusinessRegistrationModal h5Card title={title} fieldCount={fieldCount + customFieldCount} wrapClassName={["funds-action-modal", wrapClassName].filter(Boolean).join(" ")} open={open}
      desktopPresentation={{ icon: FUND_ACTION_ICONS[scope] ?? <WalletOutlined aria-hidden />, addCancel: true }}
      closable={!write.pending} maskClosable={!write.pending}
      cancelButtonProps={{ disabled: write.pending }}
      onCancel={() => { if (!write.isPending()) onCancel(); }}
      footer={!mobile && fieldConfig.ready ? submitButton : null}
      formProps={{
        id: formId,
        name: formId,
        scope,
        form,
        disabled: write.pending,
        onFinish: (values) => {
            if (showOperator && !employeesReady) return;
            if (accounts && !accounts.ready) return;
            const unavailable = accounts?.fields.filter((field) => !accounts.pools.some((pool) => pool.id === Number(values[field]) && pool.status === "ACTIVE")) ?? [];
            if (unavailable.length) {
              form.setFields(unavailable.map((name) => ({ name, errors: ["资金账户已不可用，请重新选择"] })));
              return;
            }
            onFinish(values);
          },
        initialValues,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {showOperator && reloadEmployees ? <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} /> : null}
          {intro}
          <FieldConfigContext.Provider value={fieldConfig.config}>
          <SectionLabelsContext.Provider value={labels}>
            <FieldConfigStatus scope={scope} ready={fieldConfig.ready} error={fieldConfig.error} retry={fieldConfig.retry} />
            {fieldConfig.ready && registrationForm}
          </SectionLabelsContext.Provider>
          </FieldConfigContext.Provider>
        </>
      )}
    >
      <BusinessRegistrationSection title="登记信息">
      <BusinessRegistrationGroup>
      {children}
      {showOperator ? <ResponsibleEmployeeSelect key={`${openVersion}:${title}`} name="operator_user_ids" label="操作人" employees={employees} /> : null}
      </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      <CustomFieldSections testIdSuffix={scope.toLowerCase()} />
      {mobile && (compactActions ? <div className="funds-modal-actions--compact">
        <Button disabled={write.pending} onClick={() => { if (!write.isPending()) onCancel(); }}>取消</Button>
        {submitButton}
      </div> : submitButton)}
    </BusinessRegistrationModal>
  );
}
