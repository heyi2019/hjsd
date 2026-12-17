import { actionColumnWidth } from "@/shared/lib/actionColumnWidth";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Checkbox, Form, Input, Space } from "antd";
import { useOrganizationCreateTrigger } from "./useOrganizationCreateEditor";
import { ListCard } from "@/shared/ui/ListCard";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useCallback, useEffect, useState } from "react";
import { rolesApi, type ManagedRole } from "../../shared/api/roles.api";
import { PERMISSION_LABEL, USER_ROLE_LABEL } from "../../shared/lib/labels";
import { ALL_PERMISSIONS } from "../../shared/state/session";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, Select, StatusTag } from "../../shared/ui";
import "./RolesPanel.css";

const roleName = (role: ManagedRole) => role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name;
const PERMISSION_GROUPS: { name: string; codes: readonly string[] }[] = [
  { name: "AI作图", codes: ["artwork.use", "artwork.value.manage", "artwork.configure", "artwork.usage.read"] },
  { name: "业务中心", codes: ["order.create", "order.update", "order.event.post", "order.sale", "order.cancel", "order.allocation.read", "order.allocation.manage", "installment.export"] },
  { name: "客户中心", codes: ["wechat.read", "wechat.manage", "wechat.export", "customer.read", "customer.export", "customer.create", "customer.update", "customer.contact.write", "customer.merge", "counterparty.read", "counterparty.manage"] },
  { name: "资金中心", codes: ["finance.read", "cashflow.export", "deposit.post", "finance.transfer", "finance.order.event.post", "payroll.read", "payroll.read.all", "payroll.manage", "payroll.confirm", "payroll.pay"] },
  { name: "经营中心", codes: ["report.read", "report.export"] },
  { name: "设置", codes: ["policy.manage", "field-definition.manage", "audit.read", "pool.manage", "order-type.manage", "option-set.manage"] },
];

// 与表单共用可分配权限清单，新增但尚未分类的权限仍归入设置。
const assignablePermissions = ALL_PERMISSIONS.filter(code => code !== "user.manage");
const permissionGroups = PERMISSION_GROUPS.map(group => ({
  name: group.name,
  codes: assignablePermissions.filter(code =>
    (PERMISSION_GROUPS.find(item => item.codes.includes(code))?.name ?? "设置") === group.name),
}));

export function RolesPanel() {
  const mobile = useH5Viewport();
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
  const selected = new Set(permissions);
  const selectedCount = assignablePermissions.filter(code => selected.has(code)).length;
  const warnings: string[] = [];
  if (selected.has("order.allocation.manage") && !selected.has("order.allocation.read")) warnings.push("编辑订单分润还需要查看订单分润权限。");
  if (selected.has("order.allocation.read") && !selected.has("order.create") && !selected.has("finance.read")) warnings.push("查看订单分润还需要新建订单或查看资金权限，以便读取订单台账。");
  if (selected.has("order.sale") && !selected.has("order.create")) warnings.push("从库存售出还需要新建订单权限。");
  if ((selected.has("order.sale") || selected.has("order.cancel")) && !selected.has("order.event.post") && !selected.has("finance.order.event.post")) warnings.push("售出和退款涉及资金过账，还需要登记订单事件或过账订单资金事件权限。");
  if (selected.has("order.cancel") && !selected.has("order.event.post")) warnings.push("取消非分期订单还需要登记订单事件权限。");
  if (selected.has("order.cancel") && !selected.has("order.update")) warnings.push("取消入库还需要编辑订单权限。");
  if (permissions.includes("artwork.value.manage") && !permissions.includes("artwork.use")) warnings.push("维护皮肤价值还需要使用 AI作图权限。");
  if (permissions.some(code => ["artwork.configure", "artwork.usage.read"].includes(code)) && !permissions.includes("option-set.manage")) warnings.push("作图配置和用量位于 AI 配置中，进入该设置还需要选项集管理权限。");
  if (permissions.some((permission) => ["customer.create", "customer.update", "customer.contact.write", "customer.merge"].includes(permission)) && !permissions.includes("customer.read")) warnings.push("在客户档案页面操作还需要查看客户权限。");
  if (permissions.includes("counterparty.manage") && !permissions.includes("counterparty.read")) warnings.push("在合作方页面操作还需要查看合作方权限。");
  if ((permissions.includes("wechat.manage") || permissions.includes("wechat.export")) && !permissions.includes("wechat.read")) warnings.push("管理或导出微信聊天还需要查看微信聊天权限。");
  if (permissions.includes("customer.export") && !permissions.includes("customer.read")) warnings.push("导出客户还需要查看客户权限。");
  if (selected.has("report.read") && !selected.has("finance.read")) warnings.push("经营金额报表还需查看资金权限，分润对账可单独查看。");
  if (permissions.includes("report.export") && !permissions.includes("report.read")) warnings.push("导出经营报表还需要查看报表权限。");
  if ((permissions.includes("cashflow.export") || permissions.includes("installment.export")) && !permissions.includes("finance.read") && !permissions.includes("order.create")) warnings.push("导出分期或资金流水还需要查看对应业务数据的权限。");
  if (selected.has("payroll.read.all") && !selected.has("payroll.read")) warnings.push("查看全员工资还需要查看本人工资权限。");
  if (permissions.some(code => ["payroll.manage", "payroll.confirm", "payroll.pay"].includes(code)) && !selected.has("payroll.read.all")) warnings.push("管理工资、确认结算和发放还需要查看全员工资权限。");
  if (permissions.some((permission) => permission === "payroll.manage" || permission === "payroll.confirm" || permission === "payroll.pay") && !permissions.includes("payroll.read")) warnings.push("在工资页面操作还需要查看工资权限。");
  if (permissions.some((permission) => permission.startsWith("payroll.")) && !permissions.includes("finance.read")) warnings.push("进入工资页面还需要查看资金权限。");
  const [editing, setEditing] = useState<ManagedRole | null>(null);
  const [copySource, setCopySource] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const action = useAsyncAction();
  const { firstField, triggerId } = useInlineEditorFocus(
    mobile, open ? (editing ? `edit-${editing.code}` : "create") : null, loading || action.pending,
  );
  const createId = useOrganizationCreateTrigger(mobile, open && !editing, triggerId("create"));
  const begin = (role?: ManagedRole) => {
    action.clearError();
    setEditing(role ?? null);
    setCopySource(undefined);
    form.setFieldsValue({ name: role ? roleName(role) : "", permissions: (role?.permissions ?? []).filter((code) => code !== "user.manage") });
    setOpen(true);
  };
  const submit = (values: { name: string; permissions: string[] }) => action.run(async () => {
    if (loading || error) return;
    const payload = { name: values.name.trim(), permissions: values.permissions ?? [] };
    if (editing) await rolesApi.update(editing.code, payload);
    else await rolesApi.create(payload);
    setOpen(false);
    await reload();
  });
  return <ListCard className={`roles-panel settings-record-card${open ? " roles-split" : ""}`}
    headingLevel={3} title={<>已配置角色<HelpHint label="角色">维护角色及其可使用的操作权限。</HelpHint></>}
    extra={!open && <ListActionButton permission="user.manage" disabled={action.pending || loading || Boolean(error)}
      id={createId} onClick={() => begin()}>新增</ListActionButton>}
    loading={loading && !data}>
    <ErrorBanner error={error} onRetry={() => void reload()} />
    <DataTable<ManagedRole> loadFailed={Boolean(error)} className="ui-admin-table settings-summary-records" rows={data ?? []} rowKey="code" pagination={false} loading={loading} emptyText={error ? "角色数据不可用，请点击重新加载" : "暂无角色"} h5Summary={["name", "permissions", "status"]} columns={[
      { title: "名称", key: "name", render: (_: unknown, role: ManagedRole) => roleName(role) },
      { title: "权限", key: "permissions", render: (_: unknown, role: ManagedRole) => <span className="roles-permission-count">{role.permissions.length} 项</span> },
      { title: "使用人数", key: "users", render: (_: unknown, role: ManagedRole) => role.user_count ?? 0 },
      { title: "状态", key: "status", render: (_: unknown, role: ManagedRole) => <StatusTag status={role.is_active === false ? "DISABLED" : "ACTIVE"} label={role.is_active === false ? "停用" : "启用"} /> },
      { title: "操作", key: "actions", width: mobile ? undefined : actionColumnWidth(data ?? [], role => role.code === "ADMIN" ? [44] : [44, 44, 44]),
        render: (_: unknown, role: ManagedRole) => <Space size={4} wrap>
        {role.code !== "ADMIN" && <PermissionButton permission="user.manage" size="small" disabled={action.pending || loading || Boolean(error)} id={triggerId(`edit-${role.code}`)} onClick={() => begin(role)}>编辑</PermissionButton>}
        {role.code !== "ADMIN" && <ConfirmButton permission="user.manage" size="small" disabled={action.pending || loading || Boolean(error)} title={role.is_active === false ? "启用角色" : "停用角色"} description={role.is_active === false ? "启用后该角色可重新分配和使用。" : "停用后使用该角色的用户将无法继续使用，且不能再分配该角色。"} onConfirm={async () => { await action.run(async () => { await rolesApi.setStatus(role.code, role.is_active === false); await reload(); }); }}>{role.is_active === false ? "启用" : "停用"}</ConfirmButton>}
        <span title={role.code === "ADMIN" ? "系统管理员角色不可删除" : role.user_count ? "仍有用户使用，请先调整用户角色" : undefined}><ConfirmButton permission="user.manage" size="small" disabled={action.pending || loading || Boolean(error) || role.code === "ADMIN" || (role.user_count ?? 0) > 0} danger title="删除角色" description="删除后不可恢复；仍有用户使用的角色不能删除。" onConfirm={async () => { await action.run(async () => { await rolesApi.remove(role.code); await reload(); }); }}>删除</ConfirmButton></span>
      </Space> },
    ]} />
    {!open && <ErrorBanner error={action.error} />}
    {open && <section role="region" aria-label={editing ? "编辑角色" : "新增角色"}>
      <ErrorBanner error={action.error} />
      <Form form={form} layout="vertical" onFinish={submit} disabled={action.pending} initialValues={{ permissions: [] }}>
        <div className="roles-editor-fields"><Form.Item label="角色名称" name="name" rules={[{ required: true, whitespace: true, message: "请输入角色名称" }]}><Input ref={firstField} maxLength={128} /></Form.Item>
        <Form.Item label="复制已有角色权限" hidden={Boolean(editing)}><Select aria-label="复制已有角色权限" allowClear value={copySource} placeholder="留空从空白开始" options={(data ?? []).map((r) => ({ value: r.code, label: roleName(r) }))} onChange={(code) => { setCopySource(code); form.setFieldValue("permissions", (data?.find((r) => r.code === code)?.permissions ?? []).filter((permission) => permission !== "user.manage")); }} /></Form.Item>
        </div>
        <Form.Item label="权限" name="permissions" extra="用户与角色管理仅系统管理员可操作。">
          <Checkbox.Group className="roles-permission-groups">
            {permissionGroups.map(({ name, codes }) => (
              <div className="roles-permission-group" role="group" aria-label={name} key={name}>
                <span className="roles-permission-group__title">
                  {name}
                  {!mobile && <span className="roles-permission-group__count">
                    {codes.filter(code => selected.has(code)).length}/{codes.length}
                  </span>}
                </span>
                <div className="roles-permission-group__items">
                  {codes.map(code => <Checkbox key={code} value={code}>{PERMISSION_LABEL[code] ?? code}</Checkbox>)}
                </div>
              </div>
            ))}
          </Checkbox.Group>
        </Form.Item>
        {warnings.map((warning) => <Alert key={warning} type="warning" showIcon message={warning} />)}
        <Space className={mobile ? undefined : "roles-editor-actions"}>
          {!mobile && <span className="roles-permission-total" role="status" aria-atomic="true">
            已选择 <strong>{selectedCount}/{assignablePermissions.length}</strong> 项权限
          </span>}
          <PermissionButton permission="user.manage" type="primary" htmlType="submit" loading={action.pending} disabled={loading || Boolean(error)}>保存</PermissionButton>
          <PermissionButton permission="user.manage" disabled={action.pending} onClick={() => { setOpen(false); form.resetFields(); action.clearError(); }}>取消</PermissionButton>
        </Space>
      </Form>
    </section>}
  </ListCard>;
}
