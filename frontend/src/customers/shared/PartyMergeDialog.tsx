import { MergeOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import type { NormalizedError } from "@/shared/api/client";
import type { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import type { Permission } from "@/shared/state/session";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ErrorBanner, InlineError, PermissionButton } from "@/shared/ui";

type Props = {
  title: string;
  sourceSummary?: { number: string; name: string };
  scope: "CUSTOMER" | "COUNTERPARTY";
  permission: Permission;
  open: boolean;
  form: FormInstance;
  formClassName?: string;
  write: Pick<ReturnType<typeof useAsyncAction>, "pending" | "error" | "isPending">;
  candidates: { error: NormalizedError | null; loading: boolean; retry: () => void };
  onCancel: () => void;
  onFinish: (values: Record<string, unknown>) => void;
  children: ReactNode;
};

/** 客户和合作方共用合并弹窗及候选加载提示。业务方提供权限、字段与提交操作。 */
export function PartyMergeDialog({ title, sourceSummary, scope, permission, open, form, formClassName, write, candidates, onCancel, onFinish, children }: Props) {
  const mobile = useH5Viewport();
  const formId = useId();
  const actions = <CompactActions divider={!mobile} cancelDisabled={write.pending}>
    <PermissionButton permission={permission} type="primary" danger className={mobile ? "h5-form-submit" : undefined}
      htmlType="submit" form={formId} loading={write.pending}>
      确认合并
    </PermissionButton>
  </CompactActions>;
  return <BusinessRegistrationModal
        desktopMinWidth={900}
    h5FormCards h5Sheet="adaptive" open={open} title={title} wrapClassName="customer-form-modal customer-merge-modal registration-design"
    desktopPresentation={{ icon: <MergeOutlined aria-hidden /> }}
    fieldCount={mobile ? undefined : 2}
    closable={!write.pending} maskClosable={!write.pending}
    onCancel={() => { if (!write.isPending()) onCancel(); }}
    footer={mobile ? null : actions}
    formProps={{ id: formId, form, scope, disabled: write.pending, colon: false, className: formClassName, onFinish }}
    renderContent={content => <>
      <InlineError error={write.error} />
      <ErrorBanner error={candidates.error} retrying={candidates.loading} onRetry={candidates.retry} />
      {!mobile && sourceSummary && <div className="registration-design-summary">
        <div><span>来源编号</span><strong>{sourceSummary.number}</strong></div>
        <div><span>来源名称</span><strong>{sourceSummary.name}</strong></div>
      </div>}
      {content}
    </>}
  >
    <BusinessRegistrationSection title="合并信息" h5Icon={<MergeOutlined />}>
      {children}
      {/* 收起时同步隐藏确认按钮，避免在看不到合并提示时提交。 */}
      {mobile && actions}
    </BusinessRegistrationSection>
  </BusinessRegistrationModal>;
}
