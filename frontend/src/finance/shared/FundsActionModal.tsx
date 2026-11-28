import type { FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import { BusinessActionModal as Modal, BusinessRegistrationForm, InlineError, PermissionButton } from "../../shared/ui";
import type { NormalizedError } from "../../shared/api/client";
import type { Permission } from "../../shared/state/session";
import type { EmployeeOption } from "../../shared/api/types/org";
import type { Pool } from "../../shared/api/types/finance";
import { CustomFieldSections, FieldConfigScope } from "../../shared/forms/ConfigurableField";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { EmployeeDirectoryError } from "../EmployeeDirectoryError";

type WriteState = { error: NormalizedError | null; pending: boolean; isPending: () => boolean };


/** 资金账户下拉选项只展示名称；编号仍由后端按选中 id 绑定。 */
export function poolOptions(pools: Pool[], opts?: { excludeId?: number; withTitle?: boolean }) {
  return pools
    .filter((pool) => pool.id !== opts?.excludeId)
    .map((pool) => {
      const label = pool.name;
      const disabled = pool.status !== "ACTIVE";
      return opts?.withTitle ? { value: pool.id, title: label, label, disabled } : { value: pool.id, label, disabled };
    });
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
  danger?: boolean;
  /** 错误提示之前的信息（修复单边划转的划转号）。 */
  beforeError?: ReactNode;
  /** 错误提示之后、表单之前的说明（押金释放/损失/取消的风险提示）。 */
  intro?: ReactNode;
  /** 表单内部的说明（冲销规则），位于字段之前。 */
  formIntro?: ReactNode;
  children: ReactNode;
  employees?: EmployeeOption[];
  employeeError?: unknown;
  reloadEmployees?: () => Promise<unknown>;
  showOperator?: boolean;
  accounts?: { ready: boolean; pools: Pool[]; fields: string[] };
}

/**
 * 资金中心 10 个表单弹窗的共用骨架：BusinessActionModal + InlineError + FieldConfigScope +
 * BusinessRegistrationForm 的布局属性完全一致，差异（标题/字段数/字段/文案/权限/危险态/初始值）
 * 通过 props 与 children 表达，并展示当前作用域配置的自定义字段。
 */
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
  danger,
  beforeError,
  intro,
  formIntro,
  children,
  employees = [],
  employeeError,
  reloadEmployees,
  showOperator = false,
  accounts,
}: FundsActionModalProps) {
  const formId = `finance-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <Modal title={title} fieldCount={fieldCount} wrapClassName={wrapClassName} open={open}
      closable={!write.pending} maskClosable={!write.pending}
      onCancel={() => { if (!write.isPending()) onCancel(); }} footer={null}>
      {beforeError}
      <InlineError error={write.error} />
      {showOperator && reloadEmployees ? <EmployeeDirectoryError error={employeeError} reload={reloadEmployees} /> : null}
      {intro}
      <FieldConfigScope scope={scope} active={open}>
        <BusinessRegistrationForm
          name={formId}
          layout="horizontal"
          labelAlign="left"
          labelCol={{ flex: "108px" }}
          wrapperCol={{ flex: "auto" }}
          scope={scope}
          form={form}
          onFinish={(values) => {
            if (accounts && !accounts.ready) return;
            const unavailable = accounts?.fields.filter((field) => !accounts.pools.some((pool) => pool.id === Number(values[field]) && pool.status === "ACTIVE")) ?? [];
            if (unavailable.length) {
              form.setFields(unavailable.map((name) => ({ name, errors: ["资金账户已不可用，请重新选择"] })));
              return;
            }
            onFinish(values);
          }}
          initialValues={initialValues}
        >
          {formIntro}
          {children}
          <CustomFieldSections testIdSuffix={scope.toLowerCase()} />
          {showOperator ? <ResponsibleEmployeeSelect name="operator_user_ids" label="操作人" employees={employees} /> : null}
          <PermissionButton
            permission={permission}
            type="primary"
            danger={danger}
            htmlType="submit"
            loading={write.pending}
            disabled={accounts ? !accounts.ready : false}
          >
            {submitLabel}
          </PermissionButton>
        </BusinessRegistrationForm>
      </FieldConfigScope>
    </Modal>
  );
}
