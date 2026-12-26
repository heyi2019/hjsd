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
import { ALL_PERMISSIONS, useSession } from "../../shared/state/session";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, Select, StatusTag } from "../../shared/ui";
import { RolePageEditor } from "./RolePageEditor";
import "./RolesPanel.css";

const fixedRole = (code: string) => code === "ADMIN" || code === "CUSTOM_SUPER_ADMIN";
const roleName = (role: ManagedRole) => role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name;
const PERMISSION_GROUPS: { name: string; codes: readonly string[] }[] = [
  { name: "AI作图", codes: ["artwork.use", "artwork.value.manage", "artwork.configure", "artwork.usage.read"] },
  { name: "业务中心", codes: ["order.read", "inventory.read", "installment.read", "order.export", "inventory.export", "inventory.sale", "inventory.cancel", "installment.cancel", "installment.recover", "installment.default", "installment.waive", "installment.extend", "installment.pay", "installment.settle", "order.link.customer", "order.link.counterparty", "order.create", "order.update", "order.event.post", "order.sale", "order.cancel", "order.allocation.read", "order.allocation.manage", "installment.export"] },
  { name: "客户中心", codes: ["lead.read", "wechat.read.team", "wechat.read.all", "counterparty.create", "counterparty.update", "counterparty.merge", "lead.create", "lead.update", "lead.close", "lead.convert", "wechat.read", "wechat.manage", "wechat.followup", "wechat.export", "customer.read", "customer.export", "customer.create", "customer.update", "customer.contact.write", "customer.merge", "counterparty.read", "counterparty.manage"] },
  { name: "资金中心", codes: ["deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio", "deposit.link.studio", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center", "deposit.link",
    "finance.read", "cashflow.export", "finance.order.event.post", "finance.transfer",
    "studio.create", "studio.update", "studio.delete",
    "deposit.post", "deposit.update", "deposit.release", "deposit.loss",
    "reconciliation.create", "reconciliation.resolve", "reconciliation.calibrate", "reconciliation.correct",
    "payroll.read", "payroll.read.all", "payroll.manage", "payroll.confirm", "payroll.pay",
  ] },
  { name: "工作台", codes: ["weibo.collect", "weibo.edit", "weibo.publish", "weibo.settings", "notification.read", "notification.profit", "ai-finder.use", "weibo.use"] },
  { name: "个人与版本", codes: ["account.self", "release.read"] },
  { name: "经营中心", codes: ["report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export", "report.read", "report.export", "investment.read", "studio.invest", "studio.withdraw"] },
  { name: "设置", codes: ["option-set.ai", "option-set.customer", "option-set.studio", "option-set.reminders", "role.create", "role.status", "role.delete", "user.manage", "user.status", "role.manage", "team.create", "team.status", "policy.read", "policy.start-date", "schedule.manage", "dictionary.update", "list-column.create", "list-column.source", "order.import", "order.import.edit", "order.import.revert", "user.update", "user.reset-password", "policy.manage", "field-definition.manage", "audit.read", "pool.manage", "order-type.manage", "option-set.manage"] },
];

// 与表单共用可分配权限清单，新增但尚未分类的权限仍归入设置。
const organizationGrants = new Set(["user.manage", "user.update", "user.reset-password", "user.status", "role.manage", "role.create", "role.status", "role.delete", "team.create", "team.status"]);
const permissionGroups = PERMISSION_GROUPS.map(group => ({
  name: group.name,
  codes: ALL_PERMISSIONS.filter(code =>
    (PERMISSION_GROUPS.find(item => item.codes.includes(code))?.name ?? "设置") === group.name),
}));

export function RolesPanel() {
  const mobile = useH5Viewport();
  const { role: currentRole, can } = useSession();
  const superAdmin = currentRole === "custom_super_admin";
  const admin = currentRole === "admin" || superAdmin;
  const assignablePermissions = ALL_PERMISSIONS.filter(code => code === "studio.invest" || code === "studio.withdraw"
    ? superAdmin : admin || (can(code) && !organizationGrants.has(code)));
  const load = useCallback(() => rolesApi.list(), []);
  const { data: loaded, loading, error, reload } = useSettingsResource(load);
  const data = admin ? loaded : loaded?.filter(role => !role.system && !role.user_count);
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
  if (permissions.some(code => code.startsWith("lead.") && code !== "lead.read") && !selected.has("lead.read")) warnings.push("在需求池办理还需要查看客户需求池。");
  if (permissions.some(code => ["counterparty.create", "counterparty.update", "counterparty.merge", "order.link.counterparty", "deposit.link"].includes(code)) && !selected.has("counterparty.read")) warnings.push("选择或维护合作方还需要查看合作方权限。");
  if (selected.has("order.link.customer") && !selected.has("customer.read")) warnings.push("补关联订单客户还需要查看客户权限。");
  if (selected.has("notification.profit") && !selected.has("notification.read")) warnings.push("查看分润通知还需要查看消息权限。");
  if (selected.has("order.import") && !selected.has("order.create")) warnings.push("导入订单还需要新建订单权限。");
  if ((selected.has("order.import.edit") || selected.has("order.import.revert")) && !selected.has("order.import")) warnings.push("修改导入行或撤回导入还需要导入订单权限。");
  if (selected.has("user.manage")) warnings.push("授权建号仅可选择本人权限以内的普通角色，新账号限本人范围，不分配团队和资金账户。");
  if (selected.has("role.manage")) warnings.push("委派管理只允许维护未分配的自定义角色，不能修改本人角色或转授组织管理权限。");
  if (selected.has("user.status")) warnings.push("授权启停须具备全部数据范围，仅可管理授权范围内的其他普通用户。");
  if (selected.has("team.create") || selected.has("team.status")) {
    warnings.push("已加入工作室的普通成员只能查看本人所在工作室，无法新增或启停团队。已有工作室时请由管理员办理。");
  }
  if (selected.has("user.update")) warnings.push("授权编辑仅可修改管理范围内其他非管理员的姓名。");
  if (selected.has("user.reset-password")) warnings.push("重置密码须具备全部数据范围，仅可操作权限、团队和资金账户均不超过本人的其他非管理员。");
  if (selected.has("order.allocation.manage") && !selected.has("order.allocation.read")) warnings.push("编辑订单分润还需要查看订单分润权限。");
  if (selected.has("order.allocation.read") && !selected.has("order.read")) warnings.push("查看订单分润还需要查看订单台账权限。");
  if (selected.has("inventory.sale") && !selected.has("order.sale")) warnings.push("从库存售出还需要售出及再售权限。");
  if (selected.has("order.sale") && !selected.has("order.event.post") && !selected.has("finance.order.event.post")) warnings.push("售出涉及资金过账，还需要登记订单事件或过账订单资金事件权限。");
  if (selected.has("order.cancel") && !selected.has("order.event.post")) warnings.push("普通订单取消及退款还需要登记订单事件权限，过账订单资金事件仅支持买号和售出。");
  if (selected.has("inventory.cancel") && !selected.has("order.event.post")) warnings.push("库存退款涉及资金过账，需要登记订单事件权限。");
  if (permissions.includes("artwork.value.manage") && !permissions.includes("artwork.use")) warnings.push("维护皮肤价值还需要使用 AI作图权限。");
  if (permissions.some((permission) => ["customer.create", "customer.update", "customer.contact.write", "customer.merge"].includes(permission)) && !permissions.includes("customer.read")) warnings.push("在客户档案页面操作还需要查看客户权限。");
  if (permissions.includes("counterparty.manage") && !permissions.includes("counterparty.read")) warnings.push("在合作方页面操作还需要查看合作方权限。");
  if ((permissions.includes("wechat.manage") || permissions.includes("wechat.followup") || permissions.includes("wechat.export")) && !permissions.includes("wechat.read")) warnings.push("添加跟进、管理或导出微信聊天还需要查看微信聊天权限。");
  if (permissions.includes("customer.export") && !permissions.includes("customer.read")) warnings.push("导出客户还需要查看客户权限。");
  if (selected.has("report.read") && !selected.has("finance.read")) warnings.push("经营金额报表还需查看资金权限，分润对账可单独查看。");
  if (permissions.includes("report.export") && !permissions.includes("report.read")) warnings.push("导出经营报表还需要查看报表权限。");
  if (selected.has("installment.export") && !selected.has("installment.read")) warnings.push("导出分期还需要查看分期与回款权限。");
  if (selected.has("cashflow.export") && !selected.has("cashflow.read") && !selected.has("cashflow.read.studio")) warnings.push("导出资金流水需要至少一类资金流水查看权限。");
  if (selected.has("payroll.read.all") && !selected.has("payroll.read")) warnings.push("查看全员工资还需要查看本人工资权限。");
  if (permissions.some(code => ["payroll.manage", "payroll.confirm", "payroll.pay"].includes(code)) && !selected.has("payroll.read.all")) warnings.push("管理工资、确认结算和发放还需要查看全员工资权限。");
  if (permissions.some((permission) => permission === "payroll.manage" || permission === "payroll.confirm" || permission === "payroll.pay") && !permissions.includes("payroll.read")) warnings.push("在工资页面操作还需要查看工资权限。");
  if (selected.has("finance.transfer") && !selected.has("finance.overview.read")) warnings.push("在资金总览划转还需要查看资金总览权限。");
  if ((selected.has("policy.manage") || selected.has("policy.start-date")) && !selected.has("policy.read")) warnings.push("进入分润规则页面还需要查看分润规则权限。");
  const blockers = [
    ["order.export", "order.read"], ["inventory.export", "inventory.read"],
    ["wechat.read.team", "wechat.read"], ["wechat.read.all", "wechat.read"],
  ].filter(([code, need]) => selected.has(code) && !selected.has(need))
    .map(([code, need]) => `${PERMISSION_LABEL[code]}需要${PERMISSION_LABEL[need]}。`);
  if (selected.has("wechat.read")) warnings.push(selected.has("wechat.read.all")
    ? "可查看全部微信会话，导出仍需单独授权。" : selected.has("wechat.read.team")
    ? "仅查看本人和所在有效团队的微信会话。" : "仅查看本人微信会话。");
  const [editing, setEditing] = useState<ManagedRole | null>(null);
  const added = assignablePermissions.filter(code => selected.has(code) && !editing?.permissions.includes(code));
  const removed = assignablePermissions.filter(code => !selected.has(code) && editing?.permissions.includes(code));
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
    form.setFieldsValue({ name: role ? roleName(role) : "", permissions: (role?.permissions ?? []).filter(code => assignablePermissions.some(item => item === code)) });
    setOpen(true);
  };
  const submit = (values: { name: string; permissions: string[] }) => action.run(async () => {
    if (loading || error) return;
    if (blockers.length) return;
    const payload = { name: values.name.trim(), permissions: values.permissions ?? [] };
    if (editing) await rolesApi.update(editing.code, { ...payload, expected_revision: editing.revision });
    else await rolesApi.create(payload);
    setOpen(false);
    await reload();
  });
  const disabled = action.pending || loading || Boolean(error);
  const managementActions = (role: ManagedRole) => [
    !fixedRole(role.code) && <ConfirmButton key="status" permission="role.status" size="small" disabled={disabled}
      danger={mobile && role.is_active !== false}
      title={role.is_active === false ? "启用角色" : "停用角色"}
      description={role.is_active === false ? "启用后该角色可重新分配和使用。" : "停用后使用该角色的用户将无法继续使用，且不能再分配该角色。"}
      onConfirm={async () => { await action.run(async () => { await rolesApi.setStatus(role.code, role.is_active === false, role.revision); await reload(); }); }}>
      {role.is_active === false ? "启用" : "停用"}
    </ConfirmButton>,
    <span key="delete" title={fixedRole(role.code) ? "管理员角色不可删除" : role.user_count ? "仍有用户使用，请先调整用户角色" : undefined}>
      <ConfirmButton permission="role.delete" size="small" disabled={disabled || fixedRole(role.code) || (role.user_count ?? 0) > 0}
        danger title="删除角色" description="删除后不可恢复；仍有用户使用的角色不能删除。"
        onConfirm={async () => { await action.run(async () => { await rolesApi.remove(role.code, role.revision); await reload(); }); }}>删除</ConfirmButton>
    </span>,
  ];
  return <ListCard className={`roles-panel settings-record-card${open ? " roles-split" : ""}`}
    headingLevel={3} title={<><HelpHint label="角色" text="已配置角色">维护角色及其可使用的操作权限。</HelpHint></>}
    extra={!open && <ListActionButton permission="role.create" disabled={disabled}
      id={createId} onClick={() => begin()}>新增</ListActionButton>}
    loading={loading && !data}>
    <ErrorBanner error={error} onRetry={() => void reload()} />
    <DataTable<ManagedRole> loadFailed={Boolean(error)} className="ui-admin-table settings-summary-records" rows={data ?? []} rowKey="code" pagination={false} loading={loading} emptyText={error ? "角色数据不可用，请点击重新加载" : "暂无角色"} h5Summary={["name", "permissions", "status"]}
      columns={[
      { title: "名称", key: "name", render: (_: unknown, role: ManagedRole) => roleName(role) },
      { title: "权限", key: "permissions", render: (_: unknown, role: ManagedRole) => <span className="roles-permission-count">{role.permissions.length} 项</span> },
      { title: "使用人数", key: "users", render: (_: unknown, role: ManagedRole) => role.user_count ?? 0 },
      { title: "状态", key: "status", render: (_: unknown, role: ManagedRole) => <StatusTag status={role.is_active === false ? "DISABLED" : "ACTIVE"} label={role.is_active === false ? "停用" : "启用"} /> },
      { title: "操作", key: "actions", width: mobile ? undefined : actionColumnWidth(data ?? [], role => fixedRole(role.code) ? [44] : [44, 44, 44]),
        render: (_: unknown, role: ManagedRole) => mobile && fixedRole(role.code) ? null : <Space size={4} wrap>
          {!fixedRole(role.code) && <PermissionButton permission="role.manage" size="small" disabled={disabled}
            id={triggerId(`edit-${role.code}`)} onClick={() => begin(role)}>编辑</PermissionButton>}
          {managementActions(role)}
        </Space> },
    ]} />
    {!open && <ErrorBanner error={action.error} />}
    {open && <section role="region" aria-label={editing ? "编辑角色" : "新增角色"}>
      <ErrorBanner error={action.error} />
      <Form form={form} layout="vertical" onFinish={submit} disabled={action.pending} initialValues={{ permissions: [] }}>
        <div className="roles-editor-fields"><Form.Item label="角色名称" name="name" rules={[{ required: true, whitespace: true, message: "请输入角色名称" }]}><Input ref={firstField} maxLength={128} /></Form.Item>
        <Form.Item label="复制已有角色权限" hidden={Boolean(editing)}><Select aria-label="复制已有角色权限" allowClear value={copySource} placeholder="留空从空白开始" options={(data ?? []).map((r) => ({ value: r.code, label: roleName(r) }))} onChange={(code) => { setCopySource(code); form.setFieldValue("permissions", (data?.find((r) => r.code === code)?.permissions ?? []).filter(permission => assignablePermissions.some(item => item === permission))); }} /></Form.Item>
        </div>
        <Form.Item label="权限" name="permissions" extra={admin ? "可分别委派建号、启停和角色维护。已有人员的角色和数据范围仍由系统管理员调整。" : "仅能维护未分配的自定义角色，不能转授组织管理权限。"}>
          <RolePageEditor allowed={assignablePermissions}>
            {permissionGroups.map(({ name, codes: group }) => {
              const codes = group.filter(code => assignablePermissions.includes(code));
              return codes.length > 0 && (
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
            ); })}
          </RolePageEditor>
        </Form.Item>
        {editing && (added.length > 0 || removed.length > 0) && <div role="status">
          {added.length > 0 && <div>新增 {added.length} 项 · {added.map(code => PERMISSION_LABEL[code]).join("、")}</div>}
          {removed.length > 0 && <div>移除 {removed.length} 项 · {removed.map(code => PERMISSION_LABEL[code]).join("、")}</div>}
          <div>保存后影响 {editing.user_count ?? 0} 个账号</div>
        </div>}
        {blockers.map(message => <Alert key={message} type="error" showIcon message={message} />)}
        {warnings.map((warning) => <Alert key={warning} type="warning" showIcon message={warning} />)}
        <Space className={mobile ? undefined : "roles-editor-actions"}>
          {!mobile && <span className="roles-permission-total" role="status" aria-atomic="true">
            已选择 <strong>{selectedCount}/{assignablePermissions.length}</strong> 项权限
          </span>}
          <PermissionButton permission={editing ? "role.manage" : "role.create"} type="primary" htmlType="submit" loading={action.pending} disabled={loading || Boolean(error) || blockers.length > 0}>保存</PermissionButton>
          <PermissionButton permission={editing ? "role.manage" : "role.create"} disabled={action.pending} onClick={() => { setOpen(false); form.resetFields(); action.clearError(); }}>取消</PermissionButton>
        </Space>
      </Form>
    </section>}
  </ListCard>;
}
