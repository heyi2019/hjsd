import { useOrganizationDraft } from "../shared/useOrganizationDraft";
import { UserAccessPreview } from "./UserAccessPreview";
import { UserOutlined } from "@ant-design/icons";
import { Alert, Form, Input } from "antd";
import { BusinessRegistrationModal, BusinessRegistrationSection, ErrorBanner, Select } from "@/shared/ui";
import { HelpHint } from "@/shared/ui/HelpHint";
import { PHONE_RULES } from "./userFormFields";
import type { UserActions } from "./useUserActions";
import type { UserOptions } from "./useUserOptions";

export function UserEditModal({ options, actions }: { options: UserOptions; actions: UserActions }) {
  const { admin, can, roleOptions, scopeOptions, loaded, refreshOptions } = options;
  const { editing, setEditing, editForm, editAction, mobile, updateUser } = actions;
  const draft = useOrganizationDraft(Boolean(editing), () => setEditing(null), editAction.pending);
  return <>
    {draft.guard}
    <BusinessRegistrationModal ownDiscardCheck title={`编辑用户：${editing?.display_name ?? ""}`} wrapClassName={mobile ? "user-edit-modal" : "user-edit-modal settings-overlay"} fieldCount={admin ? 6 : 1} open={Boolean(editing) && can("user.update")} onCancel={draft.cancel} onOk={() => editForm.submit()} confirmLoading={editAction.pending} okButtonProps={{ disabled: editAction.pending || actions.editBlocked }} destroyOnHidden
      desktopMinWidth={admin ? 900 : 520}
      desktopPresentation={{ icon: <UserOutlined aria-hidden /> }}
      afterOpenChange={visible => { if (visible && !mobile) editForm.focusField("display_name"); }}
      formProps={{
        fixedPurpose: "configuration",
        name: "editUser",
        form: editForm,
        onFinish: updateUser,
        onValuesChange: draft.onValuesChange,
        disabled: editAction.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={editAction.error ?? options.loadError} />
          {actions.stale && <Alert type="error" message="人员资料已变化，请取消并重新打开编辑。" />}
          {registrationForm}
        </>
      )}
    >
      <BusinessRegistrationSection title="用户信息">
      <Form.Item name="display_name" label="姓名" rules={[{ required: true }]}><Input /></Form.Item>
      {admin && <><Form.Item name="phone" label="手机号" rules={PHONE_RULES} extra="留空表示不启用免密登录">
        <Input placeholder="11 位手机号" autoComplete="tel" />
      </Form.Item>
      <Form.Item name="role" label="角色" rules={[{ required: true }]}><Select options={roleOptions} aria-label="角色" onOpenChange={(open) => { if (open) void refreshOptions("roles"); }} /></Form.Item>
      <Form.Item name="owner_scope" label="数据范围" rules={[{ required: true }]}><Select options={scopeOptions} aria-label="数据范围" /></Form.Item>
      <Form.Item name="team_ids" label="所属团队"><Select mode="multiple" optionFilterProp="label" aria-label="所属团队"
        labelRender={({ value, label }) => {
          const team = typeof value === "number" ? loaded?.teamById.get(value) : undefined;
          return team && !team.is_active ? team.name + "（已停用）" : label ?? String(value);
        }}
        options={loaded?.teamOptions} onOpenChange={(open) => { if (open) void refreshOptions("teams"); }} /></Form.Item>
      <Form.Item name="pool_ids" label={<HelpHint label="可见资金账户" text="可见资金账户">非管理员仅能使用所选账户。数据范围选全部时也需单独授权，留空表示无账户权限。</HelpHint>}><Select mode="multiple" optionFilterProp="label" aria-label="可见资金账户"
        labelRender={({ value, label }) => {
          const pool = typeof value === "number" ? loaded?.poolById.get(value) : undefined;
          return pool && pool.status === "DISABLED" ? pool.name + "（已停用）" : label ?? String(value);
        }}
        options={loaded?.poolOptions} onOpenChange={(open) => { if (open) void refreshOptions("pools"); }} /></Form.Item>
      </>}
      </BusinessRegistrationSection>
      {admin && <UserAccessPreview loaded={loaded} active={editing?.is_active} />}
    </BusinessRegistrationModal>
  </>;
}
