import { Alert, Card, Checkbox, Form, Input, Space } from "antd";
import { useCallback, useEffect, useState } from "react";
import { rolesApi, type ManagedRole } from "../../shared/api/roles.api";
import { PERMISSION_LABEL, USER_ROLE_LABEL } from "../../shared/lib/labels";
import { ALL_PERMISSIONS } from "../../shared/state/session";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { BusinessActionModal, ConfirmButton, ErrorBanner, PermissionButton, Select } from "../../shared/ui";

const roleName = (role: ManagedRole) => role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name;

export function RolesPanel() {
  const load = useCallback(() => rolesApi.list(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  useReferenceRefresh("employees", reload);
  useEffect(() => {
    const onFocus = () => { void reload(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);
  const [form] = Form.useForm<{ name: string; permissions: string[] }>();
  const permissions = Form.useWatch("permissions", form) ?? [];
  const warnings: string[] = [];
  if (permissions.some((permission) => ["customer.create", "customer.update", "customer.contact.write", "customer.merge"].includes(permission)) && !permissions.includes("customer.read")) warnings.push("在客户档案页面操作还需要查看客户权限。");
  if (permissions.includes("counterparty.manage") && !permissions.includes("counterparty.read")) warnings.push("在合作方页面操作还需要查看合作方权限。");
  if (permissions.includes("customer.export") && !permissions.includes("customer.read")) warnings.push("导出客户还需要查看客户权限。");
  if (permissions.includes("report.export") && !permissions.includes("report.read")) warnings.push("导出经营报表还需要查看报表权限。");
  if ((permissions.includes("cashflow.export") || permissions.includes("installment.export")) && !permissions.includes("finance.read") && !permissions.includes("order.create")) warnings.push("导出分期或资金流水还需要查看对应业务数据的权限。");
  if (permissions.some((permission) => permission === "payroll.manage" || permission === "payroll.pay") && !permissions.includes("payroll.read")) warnings.push("在工资页面操作还需要查看工资权限。");
  if (permissions.some((permission) => permission.startsWith("payroll.")) && !permissions.includes("finance.read")) warnings.push("进入工资页面还需要查看资金权限。");
  const [editing, setEditing] = useState<ManagedRole | null>(null);
  const [open, setOpen] = useState(false);
  const action = useAsyncAction();
  const begin = (role?: ManagedRole, copy = false) => {
    action.clearError();
    setEditing(role && !copy ? role : null);
    form.setFieldsValue({ name: role && !copy ? roleName(role) : "", permissions: (role?.permissions ?? []).filter((code) => code !== "user.manage") });
    setOpen(true);
  };
  const submit = (values: { name: string; permissions: string[] }) => action.run(async () => {
    const payload = { name: values.name.trim(), permissions: values.permissions ?? [] };
    if (editing) await rolesApi.update(editing.code, payload);
    else await rolesApi.create(payload);
    setOpen(false);
    await reload();
  });
  return <Card title="角色与权限管理" extra={<PermissionButton permission="user.manage" type="primary" disabled={action.pending} onClick={() => begin()}>新建角色</PermissionButton>} loading={loading && !data}>
    <ErrorBanner error={error} onRetry={() => void reload()} />
    <Space direction="vertical" className="ui-control-full">
      {(data ?? []).map((role) => <Space key={role.code} wrap>
        <span>{roleName(role)}（{role.permissions.length} 项权限，{role.user_count ?? 0} 人使用{role.is_active === false ? "，已停用" : ""}）</span>
        {role.code !== "ADMIN" && <PermissionButton permission="user.manage" disabled={action.pending} onClick={() => begin(role)}>编辑</PermissionButton>}
        <PermissionButton permission="user.manage" disabled={action.pending} onClick={() => begin(role, true)}>复制</PermissionButton>
        {role.code !== "ADMIN" && <ConfirmButton permission="user.manage" disabled={action.pending} title={role.is_active === false ? "启用角色" : "停用角色"} description={role.is_active === false ? "启用后该角色可重新分配和使用。" : "停用后使用该角色的用户将无法继续使用，且不能再分配该角色。"} onConfirm={async () => { await action.run(async () => { await rolesApi.setStatus(role.code, role.is_active === false); await reload(); }); }}>{role.is_active === false ? "启用" : "停用"}</ConfirmButton>}
        <span title={role.code === "ADMIN" ? "系统管理员角色不可删除" : role.user_count ? "仍有用户使用，请先调整用户角色" : undefined}><ConfirmButton permission="user.manage" disabled={action.pending || loading || Boolean(error) || role.code === "ADMIN" || (role.user_count ?? 0) > 0} danger title="删除角色" description="删除后不可恢复；仍有用户使用的角色不能删除。" onConfirm={async () => { await action.run(async () => { await rolesApi.remove(role.code); await reload(); }); }}>删除</ConfirmButton></span>
      </Space>)}
    </Space>
    {!open && <ErrorBanner error={action.error} />}
    <BusinessActionModal title={editing ? "编辑角色" : "新建角色"} open={open} onCancel={() => { if (!action.isPending()) setOpen(false); }} onOk={() => form.submit()} confirmLoading={action.pending} okText="保存" destroyOnHidden>
      <ErrorBanner error={action.error} />
      <Form form={form} layout="vertical" onFinish={submit} disabled={action.pending} initialValues={{ permissions: [] }}>
        <Form.Item label="角色名称" name="name" rules={[{ required: true, whitespace: true, message: "请输入角色名称" }]}><Input maxLength={128} /></Form.Item>
        <Form.Item label="复制已有角色权限" hidden={Boolean(editing)}><Select aria-label="复制已有角色权限" allowClear placeholder="留空从空白开始" options={(data ?? []).map((r) => ({ value: r.code, label: roleName(r) }))} onChange={(code) => form.setFieldValue("permissions", (data?.find((r) => r.code === code)?.permissions ?? []).filter((permission) => permission !== "user.manage"))} /></Form.Item>
        <Form.Item label="权限" name="permissions" extra="用户与角色管理仅系统管理员可操作。"><Checkbox.Group options={ALL_PERMISSIONS.filter((code) => code !== "user.manage").map((code) => ({ value: code, label: PERMISSION_LABEL[code] ?? code }))} /></Form.Item>
        {warnings.map((warning) => <Alert key={warning} type="warning" showIcon message={warning} />)}
      </Form>
    </BusinessActionModal>
  </Card>;
}
