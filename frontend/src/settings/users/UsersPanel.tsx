import { HelpHint } from "@/shared/ui/HelpHint";
import { useOrganizationCreateEditor } from "./useOrganizationCreateEditor";
import { LockOutlined, UserOutlined } from "@ant-design/icons";
import { useListViewColumns } from "@/shared/lib/listColumns";
import type { ColumnsType } from "antd/es/table";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { appMessage } from "../../shared/ui/appFeedback";
import { Form, Input, Space } from "antd";
import { ListCard } from "@/shared/ui/ListCard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UserHandoverModal, handoverGroups, type HandoverRequest } from "./UserHandoverModal";
import { errorMessage, normalizeError } from "../../shared/api/client";
import { teamsApi, usersApi } from "../../shared/api/org.api";
import { poolsApi } from "../../shared/api/pools.api";
import { rolesApi } from "../../shared/api/roles.api";
import type { ManagedUser } from "../../shared/api/types/org";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useKeyedLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";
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

function indexFirst<T, K>(items: T[], keyOf: (item: T) => K) {
  const index = new Map<K, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (!index.has(key)) index.set(key, item);
  }
  return index;
}

function editableFields(user: User) {
  return {
    display_name: user.display_name, phone: user.phone ?? "", role: user.role, owner_scope: user.owner_scope,
    pool_ids: user.pool_ids ?? [], team_ids: user.team_ids ?? [],
  };
}

const USER_SUMMARY = ["display_name", "username", "role"] as const;

export function UsersPanel() {
  const { can, role } = useSession();
  const admin = role === "admin" || role === "custom_super_admin";
  const canCreate = can("user.manage");
  const builtinRoleOptions = useOptionSet("USER_ROLE") ?? USER_ROLE_FALLBACK;
  const scopeOptions = useOptionSet("OWNER_SCOPE") ?? OWNER_SCOPE_FALLBACK;
  const [form] = Form.useForm();
  const [editForm] = Form.useForm();
  const [resetForm] = Form.useForm();
  const [handover, setHandover] = useState<HandoverRequest | null>(null);
  const toggleSession = useRequestSession(role);
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const editSession = useRequestSession(editing?.id ?? null);
  const resetSession = useRequestSession(resetting?.id ?? null);
  const editAction = useAsyncAction();
  const resetAction = useAsyncAction();
  const load = useCallback(async () => {
    const [rows, teams, pools, roles] = await Promise.all([usersApi.list(), admin ? teamsApi.list() : [], admin ? poolsApi.list() : [], canCreate ? rolesApi.list() : []]);
    // 随同一次加载更新索引和下拉选项，历史关联仍可查到停用项。
    return {
      rows, roles, teamCount: teams.length,
      teamById: indexFirst(teams, (team) => team.id),
      poolById: indexFirst(pools, (pool) => pool.id),
      roleByCode: indexFirst(roles, (role) => role.code),
      teamOptions: teams.filter((team) => team.is_active).map((team) => ({ value: team.id, label: team.name })),
      poolOptions: activePoolList(pools).map((pool) => ({ value: pool.id, label: pool.name })),
    };
  }, [admin, canCreate]);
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
  const managedRoles = (loaded?.roles ?? []).filter(item => role === "custom_super_admin" || item.code !== "CUSTOM_SUPER_ADMIN" && !item.permissions?.some(code => code === "studio.invest" || code === "studio.withdraw"));
  const systemRoles = managedRoles.filter((role) => role.system);
  const roleOptions: { value: string; label: string; disabled?: boolean }[] = !admin || systemRoles.length > 0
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
  const { mobile, firstField, closeEditor, createButton, editorProps } = useOrganizationCreateEditor(
    "新增用户", { loading, creating, unavailable: !loaded || Boolean(loadError) },
  );
  const submit = async (values: Record<string, string>) => {
    if (createInFlight.current || loading || loadError || !loaded) return;
    createInFlight.current = true;
    setCreating(true);
    try { await usersApi.create(values); appMessage.success("用户已创建"); form.resetFields(); closeEditor(); await reload(); }
    catch (err) { appMessage.error(errorMessage(err)); }
    finally { createInFlight.current = false; setCreating(false); }
  };
  const updateUser = async (values: ReturnType<typeof editableFields>) => {
    if (!editing) return;
    await editAction.run(async () => {
      const token = editSession.start();
      const original = editableFields(editing);
      const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(original[key as keyof typeof original])));
      await usersApi.update(editing.id, { ...(admin ? changed : { display_name: values.display_name }), expected_revision: editing.revision });
      if (!editSession.isCurrent(token)) return;
      appMessage.success("用户信息已更新");
      setEditing(null);
      await reload();
    });
  };
  const resetPassword = async (values: { password: string }) => {
    if (!resetting) return;
    await resetAction.run(async () => {
      const token = resetSession.start();
      await usersApi.resetPassword(resetting.id, values.password);
      if (!resetSession.isCurrent(token)) return;
      appMessage.success("密码已重置，下次登录需修改");
      setResetting(null);
      resetForm.resetFields();
    });
  };
  const { arrange } = useListViewColumns("USERS", !mobile);
  const { clearError: clearEditError } = editAction;
  const { clearError: clearResetError } = resetAction;
  const columns = useMemo(() => {
    const toggleUser = async (user: User) => {
      const token = toggleSession.start();
      try {
        await usersApi.update(user.id, { expected_revision: user.revision, is_active: !user.is_active });
        if (!toggleSession.isCurrent(token)) return;
        appMessage.success(user.is_active ? "用户已停用" : "用户已启用");
        await reload();
      } catch (err) {
        if (!toggleSession.isCurrent(token)) return;
        const { message, details } = normalizeError(err);
        const groups = handoverGroups(details);
        if (user.is_active && groups && admin) setHandover({ user, groups });
        else appMessage.error(groups ? "该账号有待交接订单，请联系管理员办理停用" : message);
      }
    };
    const definitions: ColumnsType<User> = [
      { title: "员工代码", dataIndex: "employee_code", render: (value?: string) => value || "-" },
      { title: "用户名", dataIndex: "username" },
      { title: "姓名", dataIndex: "display_name", render: (name: string) => mobile ? name : <span className="party-name"><span aria-hidden>{Array.from(name || "员")[0]}</span><strong>{name}</strong></span> },
      { title: "手机号", dataIndex: "phone", render: (v?: string) => v || "-" },
      { title: "角色", dataIndex: "role", render: (v: string) => { const role = loaded?.roleByCode.get(v); return role && role.name !== role.code ? role.name : USER_ROLE_LABEL[v] ?? v; } },
      { title: "数据范围", dataIndex: "owner_scope", render: (v: string) => OWNER_SCOPE_LABEL[v] ?? v },
      { title: "团队", key: "team_ids", render: (_: unknown, user: User) => (user.team_ids ?? []).map((id) => loaded?.teamById.get(id)?.name ?? id).join("、") || "-" },
      { title: "资金账户", key: "pool_ids", render: (_: unknown, user: User) => ["ADMIN", "CUSTOM_SUPER_ADMIN"].includes(user.role) ? "全部" : (user.pool_ids ?? []).map((id) => loaded?.poolById.get(id)?.name ?? id).join("、") || "-" },
      { title: "状态", dataIndex: "is_active", render: (v: boolean) => <StatusTag status={v ? "ACTIVE" : "DISABLED"} label={v ? "启用" : "停用"} /> },
      { title: "操作", key: "actions", render: (_: unknown, user: User) => role !== "custom_super_admin" && user.role === "CUSTOM_SUPER_ADMIN" ? null : <Space size={2}><PermissionButton permission="user.update" size="small" disabled={loading || Boolean(loadError)} onClick={() => { clearEditError(); setEditing(user); editForm.setFieldsValue(editableFields(user)); }}>编辑</PermissionButton>{(admin || user.can_change_status) && <ConfirmButton
            permission="user.status"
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
          </ConfirmButton>}{(admin || user.can_reset_password) && <PermissionButton permission="user.reset-password" size="small" disabled={loading || Boolean(loadError)} onClick={() => { clearResetError(); resetForm.resetFields(); setResetting(user); }}>重置密码</PermissionButton>}</Space> },
    ];
    return arrange(admin ? definitions : definitions.filter(col => col.key === "actions" || ("dataIndex" in col && ["username", "display_name", "role"].includes(String(col.dataIndex)))));
  }, [admin, arrange, clearEditError, clearResetError, editForm, loadError, loaded, loading, mobile, reload, resetForm, role, toggleSession]);
  return <>
    {admin && !mobile && loaded && !loadError && <StatRow illustrations={["user", "shield", "team"]} items={[
      { label: "人员总数", kind: "count", amount: rows.length },
      { label: "启用人员", kind: "count", amount: rows.filter(user => user.is_active).length },
      { label: "团队数量", kind: "count", amount: loaded.teamCount },
    ]} />}
    <ListCard className="organization-panel settings-record-card" headingLevel={3} title="已配置人员" extra={createButton}>
    <ErrorBanner error={loadError} onRetry={() => void reload()} retrying={loading} />
    <DataTable<User> loadFailed={Boolean(loadError)}
      h5Summary={USER_SUMMARY}
      className="ui-admin-table settings-summary-records"
      rows={rows}
      loading={loading}
      pagination={false}
      emptyText={loadError ? "用户数据不可用，请点击重新加载" : "暂无用户"}
      columns={columns}
    />
    <div {...editorProps}><BusinessRegistrationForm className="settings-editor" name="createUser" form={form} layout="inline" onFinish={submit} disabled={creating}>
      <Form.Item name="username" label="用户名" rules={[{ required: true }]}><Input ref={firstField} /></Form.Item>
      <Form.Item name="display_name" label="姓名" rules={[{ required: true }]}><Input /></Form.Item>
      {admin && <Form.Item name="phone" label="手机号" rules={PHONE_RULES}><Input placeholder="手机号（用于免密登录）" autoComplete="tel" /></Form.Item>}
      <Form.Item name="password" label="初始密码" rules={[{ required: true, min: 8 }]}><Input.Password placeholder="初始密码（至少 8 位）" /></Form.Item>
      <Form.Item name="role" label="角色" initialValue="VIEWER" rules={[{ validator: (_rule, value: string | undefined) => roleOptions.some((option) => option.value === value && !option.disabled) ? Promise.resolve() : Promise.reject(new Error("请选择可用角色")) }]}><Select options={roleOptions} aria-label="角色" className="ui-control-width-140" onOpenChange={(open) => { if (open) void refreshOptions("roles"); }} /></Form.Item>
      {admin ? <><Form.Item name="owner_scope" label="数据范围" initialValue="SELF"><Select options={scopeOptions} aria-label="数据范围" className="ui-control-width-100" /></Form.Item>
      <Form.Item name="team_ids" label="所属团队"><Select mode="multiple" optionFilterProp="label" aria-label="所属团队" options={loaded?.teamOptions} onOpenChange={(open) => { if (open) void refreshOptions("teams"); }} className="ui-control-min-180" /></Form.Item>
      <Form.Item name="pool_ids" label={<HelpHint label="可见资金账户" text="可见资金账户">非管理员仅能使用所选账户。数据范围选全部时也需单独授权，留空表示无账户权限。</HelpHint>}><Select mode="multiple" optionFilterProp="label" aria-label="可见资金账户" options={loaded?.poolOptions} onOpenChange={(open) => { if (open) void refreshOptions("pools"); }} className="ui-control-min-180" /></Form.Item>
      </> : <span>新账号仅限本人数据，不分配团队和资金账户。请联系管理员分配工作室后办理业务。</span>}
      <PermissionButton permission="user.manage" type="primary" htmlType="submit" loading={creating} disabled={loading || !loaded || Boolean(loadError) || creating}>保存</PermissionButton>
      <PermissionButton permission="user.manage" disabled={creating} onClick={() => { closeEditor(); form.resetFields(); }}>取消</PermissionButton>
    </BusinessRegistrationForm></div>
    {handover && loaded && admin && can("user.status") && <UserHandoverModal key={handover.user.id} {...handover}
      employees={loaded.rows} teams={loaded.teamById} mobile={mobile} close={() => setHandover(null)} reload={reload} />}
    <BusinessRegistrationModal h5Sheet="adaptive" title={`编辑用户：${editing?.display_name ?? ""}`} wrapClassName={mobile ? "user-edit-modal" : "user-edit-modal settings-overlay"} fieldCount={admin ? 6 : 1} open={Boolean(editing) && can("user.update")} onCancel={() => { if (!editAction.isPending()) setEditing(null); }} onOk={() => editForm.submit()} confirmLoading={editAction.pending} okButtonProps={{ disabled: editAction.pending }} destroyOnHidden
      desktopMinWidth={admin ? 900 : 520}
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
    </BusinessRegistrationModal>
    <BusinessRegistrationModal wrapClassName={mobile ? undefined : "settings-overlay"} size="compact" title={`重置密码：${resetting?.display_name ?? ""}`} open={Boolean(resetting) && can("user.reset-password")} onCancel={() => { if (!resetAction.isPending()) setResetting(null); }} onOk={() => resetForm.submit()} confirmLoading={resetAction.pending} okButtonProps={{ disabled: resetAction.pending }} destroyOnHidden
      fieldCount={1}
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
  </ListCard></>;
}
