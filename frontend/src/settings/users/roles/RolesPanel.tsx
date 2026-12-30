import { FixedForm } from "@/shared/ui/FixedForm";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { SettingsLeaveGuard } from "../../shared/SettingsLeaveGuard";
import { RoleComparison } from "./RoleComparison";
import { roleName, fixedRole, sensitive } from "./rolePermissionRules";
import { useRoleEditor } from "./useRoleEditor";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Form, Input, Space } from "antd";
import { useOrganizationCreateTrigger } from "../shared/useOrganizationCreateEditor";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useCallback, useEffect } from "react";
import { rolesApi, type ManagedRole } from "@/shared/api/roles.api";
import { PERMISSION_LABEL } from "@/shared/lib/labels";
import { ALL_PERMISSIONS, useSession } from "@/shared/state/session";
import { useSettingsListPreview } from "@/settings/shared/useSettingsListPreview";
import { useReferenceRefresh } from "@/shared/hooks/useReferenceRefresh";
import { ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, Select, StatusTag } from "@/shared/ui";
import { RolePageEditor } from "./RolePageEditor";
import "./RolesPanel.css";

const organizationGrants = new Set(["user.manage", "user.update", "user.reset-password", "user.status", "role.manage", "role.create", "role.status", "role.delete", "team.create", "team.status"]);

export function RolesPanel() {
  const { dataOwnerKey } = useSession();
  return <RoleWorkspace key={dataOwnerKey} />;
}

function RoleWorkspace() {
  const mobile = useH5Viewport();
  const { role: currentRole, can } = useSession();
  const superAdmin = currentRole === "custom_super_admin";
  const admin = currentRole === "admin" || superAdmin;
  const assignablePermissions = ALL_PERMISSIONS.filter(code => code === "studio.invest" || code === "studio.withdraw"
    ? superAdmin : admin || (can(code) && !organizationGrants.has(code)));
  const load = useCallback(() => rolesApi.list(), []);
  const { data: loaded, loading, error, reload } = useSettingsListPreview("roles", load);
  const data = admin ? loaded : loaded?.filter(role => !role.system && !role.user_count);
  useReferenceRefresh("employees", reload);
  useEffect(() => {
    const onFocus = () => { void reload(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);
  const { form, selected, selectedCount, editing, current, stale, added, removed, open, action,
    copySource, setCopySource, begin, name, warnings, blockers, missing, restricted, dirty,
    discard, setDiscard, review, setReview, cannotFill, cannotSave, close, request, confirm
  } = useRoleEditor(data ?? undefined, assignablePermissions, loading || Boolean(error), reload);
  const { firstField, triggerId } = useInlineEditorFocus(
    mobile, open ? (editing ? `edit-${editing.code}` : "create") : null, loading || action.pending,
  );
  const createId = useOrganizationCreateTrigger(mobile, open && !editing, triggerId("create"));
  const disabled = action.pending || loading || Boolean(error);
  const managementActions = (role: ManagedRole) => [
    !fixedRole(role.code) && <ConfirmButton key="status" permission="role.status" size="small" disabled={disabled || dirty}
      danger={mobile && role.is_active !== false}
      title={role.is_active === false ? "启用角色" : "停用角色"}
      description={role.is_active === false ? "启用后该角色可重新分配和使用。" : "停用后使用该角色的用户将无法继续使用，且不能再分配该角色。"}
      onConfirm={async () => { await action.run(async () => { await rolesApi.setStatus(role.code, role.is_active === false, role.revision); await reload(); }); }}>
      {role.is_active === false ? "启用" : "停用"}
    </ConfirmButton>,
    <span key="delete" title={fixedRole(role.code) ? "管理员角色不可删除" : role.user_count ? "仍有用户使用，请先调整用户角色" : undefined}>
      <ConfirmButton permission="role.delete" size="small" disabled={disabled || dirty || fixedRole(role.code) || (role.user_count ?? 0) > 0}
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
    <RoleComparison roles={data ?? []} />
    <SettingsLeaveGuard dirty={dirty} discard={close} description="角色修改尚未保存，离开后将丢失本次修改。" />
    <ConfirmDialog open={!!discard} title="放弃未保存的角色修改？" okText="放弃修改" cancelText="继续编辑"
      onCancel={() => setDiscard(undefined)} onConfirm={async () => { discard?.(); setDiscard(undefined); }} />
    <DataTable<ManagedRole> loadFailed={Boolean(error)} className="ui-admin-table settings-summary-records" rows={data ?? []} rowKey="code" pagination={false} retainResult={!!data} loading={loading} emptyText={error ? "角色数据不可用，请点击重新加载" : "暂无角色"} h5Summary={["name", "permissions", "status"]}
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
      <FixedForm fixedPurpose="configuration" form={form} layout="vertical" onFinish={() => { if (!cannotSave) setReview("save"); }} disabled={action.pending} initialValues={{ permissions: [] }}>
        <div className="roles-editor-fields"><Form.Item label="角色名称" name="name" rules={[{ required: true, whitespace: true, message: "请输入角色名称" }]}><Input ref={firstField} maxLength={128} /></Form.Item>
        <Form.Item label="复制已有角色权限" hidden={Boolean(editing)}><Select aria-label="复制已有角色权限" allowClear value={copySource} placeholder="留空从空白开始" options={(data ?? []).map((r) => ({ value: r.code, label: roleName(r) }))} onChange={(code) => { setCopySource(code); form.setFieldValue("permissions", (data?.find((r) => r.code === code)?.permissions ?? []).filter(permission => assignablePermissions.some(item => item === permission))); }} /></Form.Item>
        </div>
        <Form.Item label="权限" name="permissions" extra={admin ? "可分别委派建号、启停和角色维护。已有人员的角色和数据范围仍由系统管理员调整。" : "仅能维护未分配的自定义角色，不能转授组织管理权限。"}>
          <RolePageEditor key={editing?.code ?? "create"} allowed={assignablePermissions} original={editing?.permissions ?? []} />
        </Form.Item>
        {stale && <Alert type="error" showIcon message="角色配置已变化，请取消并重新打开编辑，再核对权限。" />}
        {editing && !stale && (added.length > 0 || removed.length > 0) && <div role="status">
          {added.length > 0 && <div>新增 {added.length} 项 · {added.map(code => PERMISSION_LABEL[code]).join("、")}</div>}
          {removed.length > 0 && <div>移除 {removed.length} 项 · {removed.map(code => PERMISSION_LABEL[code]).join("、")}</div>}
          <div>{current?.user_count == null ? "影响人数暂不可用" : `保存后影响 ${current.user_count} 个账号（跨工作室统计，含停用账号）`}</div>
          {["wechat.read", "wechat.read.all", "wechat.export"].every(code => selected.has(code)) &&
            added.some(code => ["wechat.read", "wechat.read.all", "wechat.export"].includes(code)) &&
            <strong>在已开通微信功能的工作室，相关账号将可导出工作室全部微信会话。</strong>}
          {removed.some(code => code === "finance.detail.read") && selected.has("order.event.post") &&
            <strong>仍可登记订单事件，但无法从订单资金明细回看凭证。</strong>}
        </div>}
        {restricted && <Alert type="error" message="角色包含当前不可授予的权限，已禁止保存以保留原有授权。" />}
        {missing.length > 0 && <LocalActionButton disabled={cannotFill} onDraftChange={() => setReview("fill")}>一键补齐</LocalActionButton>}
        {missing.length > 0 && cannotFill && !disabled && <Alert type="warning" message="无法补齐，请联系有权授予前置权限的管理员。" />}
        {blockers.map(message => <Alert key={message} type="error" showIcon message={message} />)}
        {warnings.map((warning) => <Alert key={warning} type="warning" showIcon message={warning} />)}
        <Space className="roles-editor-actions">
          <span className="roles-permission-total" role="status" aria-atomic="true">
            {mobile ? `已选 ${selectedCount} 项` : <>已选择 <strong>{selectedCount}/{assignablePermissions.length}</strong> 项权限</>}
          </span>
          <PermissionButton permission={editing ? "role.manage" : "role.create"} type="primary" htmlType="submit" loading={action.pending} disabled={cannotSave}>保存</PermissionButton>
          <PermissionButton permission={editing ? "role.manage" : "role.create"} disabled={action.pending} onClick={() => request(close)}>取消</PermissionButton>
        </Space>
      </FixedForm>
      {review && <ConfirmDialog open title={review === "fill" ? "补齐前置权限？" : `保存角色「${name?.trim()}」？`}
        okText={review === "fill" ? "确认补齐" : "确认保存"} cancelText="继续编辑"
        onCancel={() => setReview(undefined)} onConfirm={confirm}
        description={<div className="role-review">
          <ErrorBanner error={action.error} />
          {review === "fill" ? <>仅修改草稿，保存后生效。</> :
            <div>{editing && current?.user_count == null ? "影响人数暂不可用" : `影响 ${current?.user_count ?? 0} 个账号（含停用账号）`}</div>}
          {(review === "fill" ? [["新增", missing] as const] : [["新增", added], ["移除", removed]] as const).map(([title, codes]) =>
            <div key={title}>{title} {codes.length} 项{codes.map(code => <div key={code}>{PERMISSION_LABEL[code] ?? code}
              {sensitive(code) && <span className="role-sensitive">敏感</span>}</div>)}</div>)}
        </div>} />}
    </section>}
  </ListCard>;
}
