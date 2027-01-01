import { RegistrationSummary } from "@/shared/ui/modals/desktop/RegistrationSummary";
import { MergeOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import type { FormInstance } from "antd";
import { useId, type ReactNode } from "react";
import type { NormalizedError } from "@/shared/api/client";
import type { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import type { Permission } from "@/shared/state/session";
import { BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ErrorBanner, InlineError, PermissionButton } from "@/shared/ui";

type MergeChoice = { value: number; label: string; revision?: string; contactHint?: string | null };

/** 固定选中当时看到的版本，继续搜索或刷新候选都不能替换这份确认。 */
export function reviewedChoice(value: MergeChoice, option: { row: { revision?: string; contact_hint?: string | null } }) {
  return { ...value, revision: option.row.revision, contactHint: option.row.contact_hint };
}

export function mergeSelection(sourceRevision: string | undefined, value: unknown) {
  const target = value as MergeChoice;
  if (!sourceRevision || !target?.revision) throw new Error("档案资料不完整，请刷新后重新核对。");
  return { id: target.value, versions: { expected_source_revision: sourceRevision, expected_target_revision: target.revision } };
}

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
  onRefresh: () => void;
  onFinish: (values: Record<string, unknown>) => void;
  children: ReactNode;
};

/** 客户和合作方共用合并弹窗及候选加载提示。业务方提供权限、字段与提交操作。 */
export function PartyMergeDialog({ title, sourceSummary, scope, permission, open, form, formClassName, write, candidates, onCancel, onRefresh, onFinish, children }: Props) {
  const mobile = useH5Viewport();
  const formId = useId();
  const stale = write.error?.code === "VERSION_CONFLICT";
  const actions = <CompactActions divider={!mobile} cancelDisabled={write.pending}>
    <PermissionButton permission={permission} type="primary" danger className={mobile ? "h5-form-submit" : undefined}
      htmlType="submit" form={formId} loading={write.pending} disabled={stale}>
      确认合并
    </PermissionButton>
  </CompactActions>;
  return <BusinessRegistrationModal
    layoutScope={scope} desktopMinWidth={900}
    destroyOnHidden
    h5FormCards open={open} title={title} wrapClassName="customer-form-modal customer-merge-modal registration-design"
    desktopPresentation={{ icon: <MergeOutlined aria-hidden /> }}
    fieldCount={mobile ? undefined : 2}
    closable={!write.pending} maskClosable={!write.pending}
    onCancel={() => { if (!write.isPending()) onCancel(); }}
    footer={mobile ? null : actions}
    formProps={{ fixedPurpose: "merge", id: formId, form, disabled: write.pending, colon: false, className: formClassName, onFinish }}
    renderContent={content => <>
      <InlineError error={write.error} />
      {stale && <PermissionButton permission={permission} onClick={onRefresh}>刷新档案并重新核对</PermissionButton>}
      <ErrorBanner error={candidates.error} retrying={candidates.loading} onRetry={candidates.retry} />
      {!mobile && sourceSummary && <RegistrationSummary label="合并来源" items={[
        { label: "来源编号", icon: "number", value: sourceSummary.number },
        { label: "来源名称", icon: "name", value: sourceSummary.name },
      ]} />}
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
