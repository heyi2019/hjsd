import { OpeningStatus, useOpeningWait } from "@/shared/ui/modals/ModalLoading";
import { AuditOutlined, CheckCircleOutlined, MinusCircleOutlined, SafetyCertificateOutlined, SwapOutlined, UnlockOutlined, WalletOutlined } from "@ant-design/icons";
import { countCustomFields } from "@/shared/lib/formExtra";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { FormInstance } from "antd";
import { useId, useState, type ReactNode } from "react";
import { useOpenVersion } from "../../shared/hooks/useOpenVersion";
import { CompactActions, BusinessRegistrationModal, BusinessRegistrationGroup, BusinessRegistrationSection, InlineError, PermissionButton } from "../../shared/ui";
import type { NormalizedError } from "../../shared/api/client";
import type { Permission } from "../../shared/state/session";
import type { EmployeeOption } from "../../shared/api/types/org";
import type { Pool } from "../../shared/api/types/finance";
import { CustomFieldSections } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigBoundary, useOrderFormConfig, useOrderFormSectionLabels } from "../../shared/forms/configurable-field/context";
import { ResponsibleEmployeeSelect } from "../../shared/forms/ResponsibleEmployeeSelect";
import { EmployeeDirectoryError } from "./EmployeeDirectoryError";

const FUND_ACTION_SECTIONS: Record<string, string> = {
  FUNDTRANSFER: "划转信息",
  FUNDDEPOSIT: "押金信息",
  FUNDRELEASE: "释放信息",
  FUNDLOSS: "损失信息",
  FUNDRECON: "对账信息",
  FUNDCLEAR: "核销信息",
};

type WriteState = { error: NormalizedError | null; pending: boolean; isPending: () => boolean };

const FUND_ACTION_ICONS: Record<string, ReactNode> = {
  FUNDTRANSFER: <SwapOutlined aria-hidden />,
  FUNDDEPOSIT: <SafetyCertificateOutlined aria-hidden />,
  FUNDRELEASE: <UnlockOutlined aria-hidden />,
  FUNDLOSS: <MinusCircleOutlined aria-hidden />,
  FUNDRECON: <AuditOutlined aria-hidden />,
  FUNDCLEAR: <CheckCircleOutlined aria-hidden />,
};

interface FundsActionModalProps {
  title: string;
  h5FormCards?: boolean;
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
  desktopSummary?: ReactNode;
  children: ReactNode;
  employees?: EmployeeOption[];
  employeesReady: boolean;
  employeeError?: unknown;
  reloadEmployees?: () => Promise<unknown>;
  showOperator?: boolean;
  accounts?: { ready: boolean; pools: Pool[]; fields: string[] };
  compactActions?: boolean;
  desktopPolish?: { hint?: string };
  /** 位于默认操作人之后的字段，例如独占一行的说明。 */
  afterOperator?: ReactNode;
  proofField?: ReactNode;
}

/** 资金登记共用弹窗，在表单外展示错误与字段配置状态，在表单内追加操作人和自定义字段。 */
export function FundsActionModal({
  title,
  h5FormCards = false,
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
  desktopSummary,
  children,
  employees = [],
  employeesReady,
  employeeError,
  reloadEmployees,
  showOperator = false,
  accounts,
  compactActions = false,
  desktopPolish,
  afterOperator,
  proofField,
}: FundsActionModalProps) {
  // 这两种弹窗关闭即卸载。整次打开固定容器，避免切换容器导致表单重新挂载。
  const [host] = useState(() => {
    if (scope !== "FUNDTRANSFER" && scope !== "FUNDRECON") return;
    // 有传统滚动条时保留组件库的宽度补偿。
    if (!window.CSS?.supports?.("selector(body:has(> div))") || document.documentElement.clientWidth !== window.innerWidth) return;
    return document.getElementById("funds-dialog-host") ?? undefined;
  });
  const actionIcon = FUND_ACTION_ICONS[scope] ?? <WalletOutlined aria-hidden />;
  const formId = `finance-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const openVersion = useOpenVersion(open);
  const fieldConfig = useOrderFormConfig(open ? scope : undefined);
  const { labels } = useOrderFormSectionLabels(open ? scope : undefined);
  const customFieldCount = countCustomFields(fieldConfig.config);
  const mobile = useH5Viewport();
  const inline = mobile && h5FormCards;
  const polished = !mobile && Boolean(desktopPolish);
  const submitButton = <PermissionButton
    className={inline ? "h5-form-submit" : undefined}
    permission={permission} type="primary" danger={danger} htmlType="submit" form={formId}
    loading={write.pending} disabled={submitDisabled || (showOperator && !employeesReady) || Boolean(accounts && !accounts.ready)}
  >{submitLabel}</PermissionButton>;
  const inlineSubmit = inline && fieldConfig.ready && (compactActions
    ? <CompactActions divider={false} cancelDisabled={write.pending}>{submitButton}</CompactActions>
    : submitButton);
  const waiting = useOpeningWait(open ? scope : undefined,
    !fieldConfig.ready && !fieldConfig.error, scope);
  if (waiting) return <OpeningStatus title={title} onCancel={onCancel} />;
  return (
    <BusinessRegistrationModal getContainer={host} h5Card h5FormCards={h5FormCards}
      desktopMinWidth={fieldCount > 2 ? 900 : 720}
      title={title} fieldCount={fieldCount + customFieldCount}
      wrapClassName={["funds-action-modal registration-design", polished && "registration-design--polished", wrapClassName].filter(Boolean).join(" ")} open={open}
      desktopPresentation={{
        icon: actionIcon,
        addCancel: true,
        maximize: polished,
        hint: polished ? desktopPolish?.hint : undefined,
      }}
      closable={!write.pending} maskClosable={!write.pending}
      cancelButtonProps={{ disabled: write.pending }}
      onCancel={() => { if (!write.isPending()) onCancel(); }}
      footer={fieldConfig.ready && !inline ? submitButton : null}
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
          {!mobile && desktopSummary}
          {intro}
          <FieldConfigBoundary scope={scope} state={fieldConfig} labels={labels}>
            {registrationForm}
          </FieldConfigBoundary>
        </>
      )}
    >
      <BusinessRegistrationSection title={mobile ? "登记信息" : <>
        {actionIcon}
        {FUND_ACTION_SECTIONS[scope] ?? "登记信息"}
      </>} h5Icon={actionIcon} h5Submit={!customFieldCount && inlineSubmit}>
      <BusinessRegistrationGroup>
      {children}
      {showOperator ? <ResponsibleEmployeeSelect initializeOnCreate={scope === "FUNDTRANSFER"} key={`${openVersion}:${title}`} name="operator_user_ids" label="操作人" employees={employees} /> : null}
      {afterOperator}
      {proofField}
      </BusinessRegistrationGroup>
      </BusinessRegistrationSection>
      <CustomFieldSections testIdSuffix={scope.toLowerCase()} afterFields={inlineSubmit} />
    </BusinessRegistrationModal>
  );
}
