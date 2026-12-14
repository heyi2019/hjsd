import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { useListViewColumns } from "@/shared/lib/listColumns";
import type { ColumnsType } from "antd/es/table";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { appMessage } from "../../shared/ui/appFeedback";
import { Card, Form, Input, Space } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../shared/api/client";
import { teamsApi, usersApi } from "../../shared/api/org.api";
import { poolsApi } from "../../shared/api/pools.api";
import { rolesApi } from "../../shared/api/roles.api";
import type { ManagedUser } from "../../shared/api/types/org";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useKeyedLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import "./UsersPanel.css";
import { BusinessRegistrationModal, BusinessRegistrationForm, BusinessRegistrationSection, ConfirmButton, DataTable, ErrorBanner, PermissionButton, Select, StatusTag } from "../../shared/ui";
import { OWNER_SCOPE_LABEL, USER_ROLE_LABEL } from "../../shared/lib/labels";
import { useOptionSet } from "../../shared/lib/optionSets";

type User = ManagedUser;

// 角色/数据范围词典不可用时回落的只读集合：保证默认 VIEWER / SELF 始终是带名称的 selected option，
// 避免出现"控件外游离文本"。来源与对应 *_LABEL 一致。
const USER_ROLE_FALLBACK = Object.entries(USER_ROLE_LABEL).map(([value, label]) => ({ value, label }));
const OWNER_SCOPE_FALLBACK = Object.entries(OWNER_SCOPE_LABEL).map(([value, label]) => ({ value, label }));

/** 手机号是手机号验证码 / 微信扫码登录的准入依据（后端按同一正则归一化+校验）。
 *  留空合法（= 不启用免密登录），非空必须是 11 位大陆手机号——避免「配进去了但登录
 *  说未开通」这种只能靠翻库排查的问题。 */
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const PHONE_RULES = [
  {
    validator: (_: unknown, value?: string) => {
      const text = (value ?? "").trim();
      if (!text) return Promise.resolve();
      return PHONE_PATTERN.test(text)
        ? Promise.resolve()
        : Promise.reject(new Error("请输入正确的 11 位手机号"));
    },
  },
];

// 三个表单必须各自 name：antd 只有在 <Form name> 存在时才给控件 id 加前缀，
// 否则本页的 phone / password 在「新增」「编辑」「重置密码」之间会重复成同一个 DOM id，
// 导致 <label for> 绑定到错误的输入框（点标签聚焦错位、读屏播报错乱）。
import { StatRow } from "../../shared/ui/StatCard";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";

export function UsersPanel() {
  const mobile = useH5Viewport();
  const builtinRoleOptions = useOptionSet("USER_ROLE") ?? USER_ROLE_FALLBACK;
  const scopeOptions = useOptionSet("OWNER_SCOPE") ?? OWNER_SCOPE_FALLBACK;
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [resetForm] = Form.useForm();
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const editAction = useAsyncAction();
  const resetAction = useAsyncAction();
  const load = useCallback(async () => {
    const [rows, teams, pools, roles] = await Promise.all([usersApi.list(), teamsApi.list(), poolsApi.list(), rolesApi.list()]);
    return { rows, teams, pools, roles };
  }, []);
  const handleLoadError = useCallback((cause: { message: string }) => {
    appMessage.error(cause.message);
  }, []);
  const { data: loaded, loading, error: loadError, reload } = useSettingsResource(load, { onError: handleLoadError });
  useReferenceRefresh("employees", reload, true);
  useReferenceRefresh("teams", reload);
  useReferenceRefresh("pools", reload);
  const optionsRequest = useKeyedLatestRequest<"teams" | "pools" | "roles">();
  const refreshOptions = async (resource: "teams" | "pools" | "roles") => {
    const request = optionsRequest.start(resource);
    try {
      if (resource === "teams") await teamsApi.list({ fresh: true });
      else if (resource === "pools") await poolsApi.list({ fresh: true });
      else await rolesApi.list();
      if (optionsRequest.isCurrent(resource, request)) await reload();
    } catch {
      if (optionsRequest.isCurrent(resource, request)) appMessage.warning("选项刷新失败，请稍后重试");
    }
  };
  const rows = loaded?.rows ?? [];
  const teams = loaded?.teams ?? [];
  const pools = loaded?.pools ?? [];
  const managedRoles = loaded?.roles ?? [];
  const systemRoles = managedRoles.filter((role) => role.system);
  const roleOptions: { value: string; label: string; disabled?: boolean }[] = systemRoles.length > 0
    ? managedRoles.map((role) => ({ value: role.code, label: role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name, disabled: role.is_active === false }))
    : [...builtinRoleOptions, ...managedRoles.filter((role) => !role.system).map((role) => ({ value: role.code, label: role.name, disabled: role.is_active === false }))];
  useEffect(() => {
    if (!loaded) return;
    const selected = form.getFieldValue("role");
    if (selected && !roleOptions.some((option) => option.value === selected && !option.disabled)) {
      form.setFieldValue("role", undefined);
    }
  }, [form, loaded, roleOptions]);
  const createInFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const submit = async (values: Record<string, string>) => {
    if (createInFlight.current || loading || loadError || !loaded) return;
    createInFlight.current = true;
    setCreating(true);
    try { await usersApi.create(values); appMessage.success("用户已创建"); form.resetFields(); setEditorOpen(false); await reload(); }
    catch (err) { appMessage.error(errorMessage(err)); }
    finally { createInFlight.current = false; setCreating(false); }
  };
  const updateUser = async (values: Record<string, string>) => {
    if (!editing) return;
    await editAction.run(async () => { await usersApi.update(editing.id, values); appMessage.success("用户信息已更新"); setEditing(null); await reload(); });
  };
  const toggleUser = async (user: User) => {
    try { await usersApi.update(user.id, { is_active: !user.is_active }); appMessage.success(user.is_active ? "用户已停用" : "用户已启用"); await reload(); }
    catch (err) { appMessage.error(errorMessage(err)); }
  };
  const resetPassword = async (values: { password: string }) => {
    if (!resetting) return;
    await resetAction.run(async () => { await usersApi.resetPassword(resetting.id, values.password); appMessage.success("密码已重置，下次登录需修改"); setResetting(null); resetForm.resetFields(); });
  };
  const { firstField, triggerId } = useInlineEditorFocus(mobile, editorOpen ? "create" : null, loading || creating);
  const { arrange } = useListViewColumns("USERS", !mobile);
  const columns: ColumnsType<User> = [
    { title: "员工代码", dataIndex: "employee_code", render: (value?: string) => value || "-" },
    { title: "用户名", dataIndex: "username" },
    { title: "姓名", dataIndex: "display_name", render: (name: string) => mobile ? name : <span className="party-name"><span aria-hidden>{Array.from(name || "员")[0]}</span><strong>{name}</strong></span> },
    { title: "手机号", dataIndex: "phone", render: (v?: string) => v || "-" },
    { title: "角色", dataIndex: "role", render: (v: string) => { const role = managedRoles.find((item) => item.code === v); return role && role.name !== role.code ? role.name : USER_ROLE_LABEL[v] ?? v; } },
    { title: "数据范围", dataIndex: "owner_scope", render: (v: string) => OWNER_SCOPE_LABEL[v] ?? v },
    { title: "团队", key: "team_ids", render: (_: unknown, user: User) => (user.team_ids ?? []).map((id) => teams.find((team) => team.id === id)?.name ?? id).join("、") || "-" },
    { title: "资金账户", key: "pool_ids", render: (_: unknown, user: User) => user.role === "ADMIN" || user.owner_scope === "ALL" ? "全部" : (user.pool_ids ?? []).map((id) => pools.find((pool) => pool.id === id)?.name ?? id).join("、") || "-" },
    { title: "状态", dataIndex: "is_active", render: (v: boolean) => <StatusTag status={v ? "ACTIVE" : "DISABLED"} label={v ? "启用" : "停用"} /> },
    { title: "操作", key: "actions", render: (_: unknown, user: User) => <Space size={2}><PermissionButton permission="user.manage" size="small" disabled={loading || Boolean(loadError)} onClick={() => { editAction.clearError(); setEditing(user); editForm.setFieldsValue({ display_name: user.display_name, phone: user.phone ?? "", role: user.role, owner_scope: user.owner_scope, pool_ids: user.pool_ids ?? [], team_ids: user.team_ids ?? [] }); }}>编辑</PermissionButton><ConfirmButton
          permission="user.manage"
          size="small"
          disabled={loading || Boolean(loadError)}
          title={user.is_active ? "停用该用户" : "启用该用户"}
          description={user.is_active
            ? "停用后该用户立即无法登录，其在途业务不受影响。"
            : "启用后该用户可重新登录。"}
          danger={user.is_active}
          onConfirm={() => toggleUser(user)}
        >
          {user.is_active ? "停用" : "启用"}
        </ConfirmButton><PermissionButton permission="user.manage" size="small" disabled={loading || Boolean(loadError)} onClick={() => { resetAction.clearError(); resetForm.resetFields(); setResetting(user); }}>重置密码</PermissionButton></Space> },
  ];
  return <>
    {!mobile && loaded && !loadError && <StatRow illustrations={["user", "shield", "team"]} items={[
      { label: "人员总数", kind: "count", amount: rows.length },
      { label: "启用人员", kind: "count", amount: rows.filter(user => user.is_active).length },
      { label: "团队数量", kind: "count", amount: teams.length },
    ]} />}
    <Card className="glass" title={<h3 className="ui-card-heading">已配置人员</h3>} extra={!editorOpen && <PermissionButton permission="user.manage" type="primary" disabled={loading || !loaded || Boolean(loadError)} id={triggerId("create")} onClick={() => setEditorOpen(true)}>新增</PermissionButton>}>
    <ErrorBanner error={loadError} onRetry={() => void reload()} retrying={loading} />
    <DataTable<User>
      h5Summary={["display_name", "username", "role"]}
      className="ui-admin-table settings-summary-records"
      rows={rows}
      loading={loading}
      page={1}
      pageSize={Math.max(rows.length, 20)}
      total={rows.length}
      onPageChange={() => undefined}
      pagination={false}
      emptyText={loadError ? "用户数据不可用，请点击重新加载" : "暂无用户"}
      columns={arrange(columns)}
    />
    <div hidden={!editorOpen}><BusinessRegistrationForm className="settings-editor" name="createUser" form={form} layout="inline" onFinish={submit} disabled={creating}>
      <Form.Item name="username" label="用户名" rules={[{ required: true }]}><Input ref={firstField} placeholder="用户名" /></Form.Item>
      <Form.Item name="display_name" label="姓名" rules={[{ required: true }]}><Input placeholder="姓名" /></Form.Item>
      <Form.Item name="phone" label="手机号" rules={PHONE_RULES}><Input placeholder="手机号（用于免密登录）" autoComplete="tel" /></Form.Item>
      <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8 }]}><Input.Password placeholder="初始密码（至少 8 位）" /></Form.Item>
      <Form.Item name="role" label={mobile ? undefined : "角色"} initialValue="VIEWER" rules={[{ validator: (_rule, value: string | undefined) => roleOptions.some((option) => option.value === value && !option.disabled) ? Promise.resolve() : Promise.reject(new Error("请选择可用角色")) }]}><Select options={roleOptions} aria-label="角色" placeholder="请选择角色" className="ui-control-width-140" onOpenChange={(open) => { if (open) void refreshOptions("roles"); }} /></Form.Item>
      <Form.Item name="owner_scope" label={mobile ? undefined : "数据范围"} initialValue="SELF"><Select options={scopeOptions} aria-label="数据范围" className="ui-control-width-100" /></Form.Item>
      <Form.Item name="team_ids" label={mobile ? undefined : "所属团队"}><Select mode="multiple" optionFilterProp="label" aria-label="所属团队" options={teams.filter((team) => team.is_active).map((team) => ({ value: team.id, label: team.name }))} onOpenChange={(open) => { if (open) void refreshOptions("teams"); }} placeholder="所属团队" className="ui-control-min-180" /></Form.Item>
      <Form.Item name="pool_ids" label={mobile ? undefined : "可见资金账户"}><Select mode="multiple" optionFilterProp="label" aria-label="可见资金账户" options={activePoolList(pools).map((pool) => ({ value: pool.id, label: pool.name }))} onOpenChange={(open) => { if (open) void refreshOptions("pools"); }} placeholder="可见资金账户" className="ui-control-min-180" /></Form.Item>
      <PermissionButton permission="user.manage" type="primary" htmlType="submit" loading={creating} disabled={loading || !loaded || Boolean(loadError) || creating}>保存</PermissionButton>
      <PermissionButton permission="user.manage" disabled={creating} onClick={() => { setEditorOpen(false); form.resetFields(); }}>取消</PermissionButton>
    </BusinessRegistrationForm></div>
    <BusinessRegistrationModal title={`编辑用户：${editing?.display_name ?? ""}`} wrapClassName={mobile ? "user-edit-modal" : "user-edit-modal settings-overlay"} fieldCount={6} open={Boolean(editing)} onCancel={() => { if (!editAction.isPending()) setEditing(null); }} onOk={() => editForm.submit()} confirmLoading={editAction.pending} okButtonProps={{ disabled: editAction.pending }} destroyOnHidden
      desktopPresentation={{ icon: <UserOutlined aria-hidden /> }}
      afterOpenChange={visible => { if (visible && !mobile) editForm.focusField("display_name"); }}
      formProps={{
        name: "editUser",
        form: editForm,
        onFinish: updateUser,
        disabled: editAction.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={editAction.error} />
          {registrationForm}
        </>
      )}
    >
      <BusinessRegistrationSection title="用户信息">
      <Form.Item name="display_name" label="姓名" rules={[{ required: true }]}><Input /></Form.Item>
      <Form.Item name="phone" label="手机号" rules={PHONE_RULES} extra="留空表示不启用免密登录">
        <Input placeholder="11 位手机号" autoComplete="tel" />
      </Form.Item>
      <Form.Item name="role" label="角色" rules={[{ required: true }]}><Select options={roleOptions} aria-label="角色" onOpenChange={(open) => { if (open) void refreshOptions("roles"); }} /></Form.Item>
      <Form.Item name="owner_scope" label="数据范围" rules={[{ required: true }]}><Select options={scopeOptions} aria-label="数据范围" /></Form.Item>
      <Form.Item name="team_ids" label="所属团队"><Select mode="multiple" optionFilterProp="label" aria-label="所属团队"
        labelRender={({ value, label }) => {
          const team = teams.find(row => row.id === value);
          return team && !team.is_active ? team.name + "（已停用）" : label ?? String(value);
        }}
        options={teams.filter((team) => team.is_active).map((team) => ({ value: team.id, label: team.name }))} onOpenChange={(open) => { if (open) void refreshOptions("teams"); }} /></Form.Item>
      <Form.Item name="pool_ids" label="可见资金账户"><Select mode="multiple" optionFilterProp="label" aria-label="可见资金账户"
        labelRender={({ value, label }) => {
          const pool = pools.find(row => row.id === value);
          return pool && pool.status === "DISABLED" ? pool.name + "（已停用）" : label ?? String(value);
        }}
        options={activePoolList(pools).map((pool) => ({ value: pool.id, label: pool.name }))} onOpenChange={(open) => { if (open) void refreshOptions("pools"); }} /></Form.Item>
      </BusinessRegistrationSection>
    </BusinessRegistrationModal>
    <BusinessRegistrationModal wrapClassName={mobile ? undefined : "settings-overlay"} size="compact" title={`重置密码：${resetting?.display_name ?? ""}`} open={Boolean(resetting)} onCancel={() => { if (!resetAction.isPending()) setResetting(null); }} onOk={() => resetForm.submit()} confirmLoading={resetAction.pending} okButtonProps={{ disabled: resetAction.pending }} destroyOnHidden
      desktopPresentation={{ icon: <LockOutlined aria-hidden /> }}
      afterOpenChange={visible => { if (visible && !mobile) resetForm.focusField("password"); }}
      formProps={{
        name: "resetUser",
        form: resetForm,
        onFinish: resetPassword,
        disabled: resetAction.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <ErrorBanner error={resetAction.error} />
          {registrationForm}
        </>
      )}
    >
      <Form.Item name="password" label="新密码" rules={[{ required: true, min: 8, message: "密码至少 8 位" }]}><Input.Password placeholder="新密码（至少 8 位）" autoComplete="new-password" /></Form.Item>
    </BusinessRegistrationModal>
  </Card></>;
}
