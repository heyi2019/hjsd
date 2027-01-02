import { Form, Input } from "antd";
import { BusinessRegistrationForm, PermissionButton, Select } from "@/shared/ui";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useOrganizationDraft } from "../shared/useOrganizationDraft";
import { UserAccessPreview } from "./UserAccessPreview";
import { PHONE_RULES } from "./userFormFields";
import type { UserOptions } from "./useUserOptions";
import type { UserActions } from "./useUserActions";

export function UserCreateForm({ options, actions }: { options: UserOptions; actions: UserActions }) {
  const { admin, form, loaded, loading, loadError, roleOptions, scopeOptions, refreshOptions } = options;
  const { editorProps, creating, firstField, submit, closeEditor } = actions;
  const draft = useOrganizationDraft(!editorProps.hidden, () => { closeEditor(); form.resetFields(); }, creating);
  return <>
    {draft.guard}
    <div {...editorProps}><BusinessRegistrationForm fixedPurpose="configuration" className="settings-editor" name="createUser" form={form} layout="inline" onValuesChange={draft.onValuesChange} onFinish={submit} disabled={creating}>
      {!editorProps.hidden && <>
        <Form.Item name="username" label="用户名" rules={[{ required: true }]}><Input ref={firstField} /></Form.Item>
        <Form.Item name="display_name" label="姓名" rules={[{ required: true }]}><Input /></Form.Item>
        {admin && <Form.Item name="phone" label="手机号" rules={PHONE_RULES}><Input placeholder="手机号（用于免密登录）" autoComplete="tel" /></Form.Item>}
        <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8 }]}><Input.Password placeholder="初始密码（至少 8 位）" /></Form.Item>
        <Form.Item name="role" label="角色" initialValue="VIEWER" rules={[{ validator: (_rule, value: string | undefined) => roleOptions.some((option) => option.value === value && !option.disabled) ? Promise.resolve() : Promise.reject(new Error("请选择可用角色")) }]}><Select options={roleOptions} aria-label="角色" className="ui-control-width-140" onOpenChange={(open) => { if (open) void refreshOptions("roles"); }} /></Form.Item>
        {admin ? <><Form.Item name="owner_scope" label="数据范围" initialValue="SELF"><Select options={scopeOptions} aria-label="数据范围" className="ui-control-width-100" /></Form.Item>
        <Form.Item name="team_ids" label="所属团队"><Select mode="multiple" optionFilterProp="label" aria-label="所属团队" options={loaded?.teamOptions} onOpenChange={(open) => { if (open) void refreshOptions("teams"); }} className="ui-control-min-180" /></Form.Item>
        <Form.Item name="pool_ids" label={<HelpHint label="可见资金账户" text="可见资金账户">非管理员仅能使用所选账户。数据范围选全部时也需单独授权，留空表示无账户权限。</HelpHint>}><Select mode="multiple" optionFilterProp="label" aria-label="可见资金账户" options={loaded?.poolOptions} onOpenChange={(open) => { if (open) void refreshOptions("pools"); }} className="ui-control-min-180" /></Form.Item>
        </> : <span>新账号仅限本人数据，不分配团队和资金账户。请联系管理员分配工作室后办理业务。</span>}
        {admin && <UserAccessPreview loaded={loaded} />}
        <div className="organization-submit"><PermissionButton permission="user.manage" type="primary" htmlType="submit" loading={creating} disabled={loading || !loaded || Boolean(loadError) || creating}>保存</PermissionButton>
        <PermissionButton permission="user.manage" disabled={creating} onClick={draft.cancel}>取消</PermissionButton></div>
      </>}
    </BusinessRegistrationForm></div>
  </>;
}
