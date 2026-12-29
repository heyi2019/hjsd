import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { UserAccessSimulation } from "./UserAccessSimulation";
import { UserAccessReview } from "./UserAccessReview";
import { UserAccessPreview } from "./UserAccessPreview";
import { Form, Input, Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useMemo } from "react";
import type { ManagedUser as User } from "@/shared/api/types/org";
import { OWNER_SCOPE_LABEL, USER_ROLE_LABEL } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, PermissionButton, Select, StatusTag } from "@/shared/ui";
import { HelpHint } from "@/shared/ui/HelpHint";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { StatRow } from "@/shared/ui/statistics/StatCard";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { H5UserName, H5UserRole } from "@h5/settings/users/members/H5UserIdentity";
import { PasswordResetModal } from "./PasswordResetModal";
import { UserEditModal } from "./UserEditModal";
import { UserHandoverModal } from "./UserHandoverModal";
import { editableFields, PHONE_RULES } from "./userFormFields";
import { useUserActions } from "./useUserActions";
import { useUserOptions } from "./useUserOptions";
import "./UsersPanel.css";

const USER_SUMMARY = ["display_name", "role", "username"] as const;

export function UsersPanel() {
  const options = useUserOptions();
  const actions = useUserActions(options);
  const { admin, can, role, form, loaded, loading, loadError, reload, rows, roleOptions, scopeOptions, refreshOptions } = options;
  const { editForm, setEditing, editAction, resetForm, setResetting, resetAction, toggleUser, handover, setHandover,
    mobile, firstField, createButton, creating, closeEditor, editorProps, submit } = actions;
  const { arrange } = useListViewColumns("USERS", !mobile);
  const { clearError: clearEditError } = editAction;
  const { clearError: clearResetError } = resetAction;
  const columns = useMemo(() => {
    const definitions: ColumnsType<User> = [
      { title: "员工代码", dataIndex: "employee_code", render: (value?: string) => value || "-" },
      { title: "用户名", dataIndex: "username" },
      { title: "姓名", dataIndex: "display_name", render: (name: string) => mobile ? <H5UserName name={name} /> : <span className="party-name"><span aria-hidden>{Array.from(name || "员")[0]}</span><strong>{name}</strong></span> },
      { title: "手机号", dataIndex: "phone", render: (v?: string) => v || "-" },
      { title: "角色", dataIndex: "role", render: (code: string) => {
        const role = loaded?.roleByCode.get(code);
        const label = role && role.name !== role.code ? role.name : USER_ROLE_LABEL[code] ?? code;
        return mobile ? <H5UserRole code={code} label={label} /> : label;
      } },
      { title: "数据范围", dataIndex: "owner_scope", render: (v: string) => OWNER_SCOPE_LABEL[v] ?? v },
      { title: "团队", key: "team_ids", render: (_: unknown, user: User) => (user.team_ids ?? []).map((id) => loaded?.teamById.get(id)?.name ?? id).join("、") || "-" },
      { title: "资金账户", key: "pool_ids", render: (_: unknown, user: User) => ["ADMIN", "CUSTOM_SUPER_ADMIN"].includes(user.role) ? "全部" : (user.pool_ids ?? []).map((id) => loaded?.poolById.get(id)?.name ?? id).join("、") || "-" },
      { title: "状态", dataIndex: "is_active", render: (v: boolean) => <StatusTag status={v ? "ACTIVE" : "DISABLED"} label={v ? "启用" : "停用"} /> },
      { title: "操作", key: "actions", render: (_: unknown, user: User) => role !== "custom_super_admin" && user.role === "CUSTOM_SUPER_ADMIN" ? null : <Space size={2}>
          <PermissionButton permission="user.update" size="small" icon={mobile && <H5SettingsIcon name="pencil" size={15} />}
            disabled={loading || Boolean(loadError)} onClick={() => { clearEditError(); setEditing(user); editForm.setFieldsValue(editableFields(user)); }}>编辑</PermissionButton>
          {(admin || user.can_change_status) && <ConfirmButton
            permission="user.status"
            icon={mobile && <H5SettingsIcon name={user.is_active ? "ban" : "check"} size={15} />}
            size="small"
            disabled={loading || Boolean(loadError)}
            title={user.is_active ? "停用该用户" : "启用该用户"}
            description={user.is_active
              ? "停用后该用户无法登录，待跟进需求退回未分配。有在途订单时需先处理交接。"
              : "启用后该用户可重新登录。"}
            okText={user.is_active ? "确认停用" : "确认启用"}
            danger={user.is_active}
            onConfirm={() => toggleUser(user)}
          >
            {user.is_active ? "停用" : "启用"}
          </ConfirmButton>}
          {(admin || user.can_reset_password) && <PermissionButton permission="user.reset-password" size="small"
            icon={mobile && <H5SettingsIcon name="key" size={15} />} disabled={loading || Boolean(loadError)}
            onClick={() => { clearResetError(); resetForm.resetFields(); setResetting(user); }}>重置密码</PermissionButton>}
        </Space> },
    ];
    return arrange(admin ? definitions : definitions.filter(col => col.key === "actions" || ("dataIndex" in col && ["username", "display_name", "role"].includes(String(col.dataIndex)))));
  }, [admin, arrange, clearEditError, clearResetError, editForm, loadError, loaded, loading, mobile, resetForm, role, toggleUser]);
  if (mobile && loading && !loaded) return <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>;
  return <>
    {admin && !mobile && !loadError && <StatRow items={[
      { label: "人员总数", icon: <IndicatorArt kind="staff" />, kind: "count", amount: loaded ? rows.length : null },
      { label: "启用人员", icon: <IndicatorArt kind="activeStaff" />, kind: "count", amount: loaded ? rows.filter(user => user.is_active).length : null },
      { label: "团队数量", icon: <IndicatorArt kind="teams" />, kind: "count", amount: loaded?.teamCount ?? null },
    ]} />}
    <ListCard className="organization-panel settings-record-card h5-settings-cards" headingLevel={3}
      title={<>{mobile && <H5SettingsIcon name="team" size={21} />}已配置人员</>} extra={createButton}>
    <ErrorBanner error={loadError} onRetry={() => void reload()} retrying={loading} />
    {admin && loaded && !loadError && !loading && <><UserAccessReview loaded={loaded} /><UserAccessSimulation loaded={loaded} /></>}
    <DataTable<User> loadFailed={Boolean(loadError)}
      h5Summary={USER_SUMMARY}
      className="ui-admin-table settings-summary-records"
      rows={rows}
      loading={loading}
      pagination={false}
      emptyText={loadError ? "用户数据不可用，请点击重新加载" : "暂无用户"}
      columns={columns}
    />
    <div {...editorProps}><BusinessRegistrationForm fixedPurpose="configuration" className="settings-editor" name="createUser" form={form} layout="inline" onFinish={submit} disabled={creating}>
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
      <PermissionButton permission="user.manage" type="primary" htmlType="submit" loading={creating} disabled={loading || !loaded || Boolean(loadError) || creating}>保存</PermissionButton>
      <PermissionButton permission="user.manage" disabled={creating} onClick={() => { closeEditor(); form.resetFields(); }}>取消</PermissionButton>
    </BusinessRegistrationForm></div>
    {handover && loaded && admin && can("user.status") && <UserHandoverModal key={handover.user.id} {...handover}
      employees={loaded.rows} teams={loaded.teamById} mobile={mobile} close={() => setHandover(null)} reload={reload} />}
    <UserEditModal options={options} actions={actions} />
    <PasswordResetModal actions={actions} />
  </ListCard></>;
}
