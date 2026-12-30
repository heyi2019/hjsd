import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { UserAccessSimulation } from "./UserAccessSimulation";
import { UserAccessReview } from "./UserAccessReview";
import { UserCreateForm } from "./UserCreateForm";
import { useOrganizationFilters } from "../shared/useOrganizationFilters";
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useMemo } from "react";
import type { ManagedUser as User } from "@/shared/api/types/org";
import { OWNER_SCOPE_LABEL, USER_ROLE_LABEL } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { ConfirmButton, DataTable, ErrorBanner, PermissionButton, StatusTag } from "@/shared/ui";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { StatRow } from "@/shared/ui/statistics/StatCard";
import { H5SettingsIcon } from "@h5/settings/shared/H5SettingsIcon";
import { H5UserName, H5UserRole } from "@h5/settings/users/members/H5UserIdentity";
import { PasswordResetModal } from "./PasswordResetModal";
import { UserEditModal } from "./UserEditModal";
import { UserHandoverModal } from "./UserHandoverModal";
import { editableFields } from "./userFormFields";
import { useUserActions } from "./useUserActions";
import { useUserOptions } from "./useUserOptions";
import "./UsersPanel.css";

const USER_SUMMARY = ["display_name", "role", "username"] as const;

export function UsersPanel() {
  const options = useUserOptions();
  const actions = useUserActions(options);
  const { admin, can, role, loaded, loading, loadError, reload, rows } = options;
  const { editForm, setEditing, editAction, resetForm, setResetting, resetAction, toggleUser, handover, setHandover,
    mobile, createButton, editorProps } = actions;
  const filters = useOrganizationFilters(rows, true, admin && loaded ? { roles: loaded.roleByCode, teams: loaded.teamById } : undefined);
  const unavailable = loading || Boolean(loadError) || !editorProps.hidden;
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
            disabled={unavailable} onClick={() => { clearEditError(); setEditing(user); editForm.setFieldsValue(editableFields(user)); }}>编辑</PermissionButton>
          {(admin || user.can_change_status) && <ConfirmButton
            permission="user.status"
            icon={mobile && <H5SettingsIcon name={user.is_active ? "ban" : "check"} size={15} />}
            size="small"
            disabled={unavailable}
            title={user.is_active ? "停用该用户" : "启用该用户"}
            description={user.is_active
              ? <><strong>{user.display_name}（{user.username}）</strong>
                <div>停用后该用户无法登录，待跟进需求退回未分配。有在途订单时需先处理交接。</div>
                <div>{admin ? "如需交接，请按工作室选择接手人或填写保留说明，再确认停用。" : "如需交接，请联系管理员处理。"}</div></>
              : "启用后该用户可重新登录。"}
            okText={user.is_active ? "确认停用" : "确认启用"}
            danger={user.is_active}
            onConfirm={() => toggleUser(user)}
          >
            {user.is_active ? "停用" : "启用"}
          </ConfirmButton>}
          {(admin || user.can_reset_password) && <PermissionButton permission="user.reset-password" size="small"
            icon={mobile && <H5SettingsIcon name="key" size={15} />} disabled={unavailable}
            onClick={() => { clearResetError(); resetForm.resetFields(); setResetting(user); }}>重置密码</PermissionButton>}
        </Space> },
    ];
    return arrange(admin ? definitions : definitions.filter(col => col.key === "actions" || ("dataIndex" in col && ["username", "display_name", "role"].includes(String(col.dataIndex)))));
  }, [admin, arrange, clearEditError, clearResetError, editForm, unavailable, loaded, mobile, resetForm, role, toggleUser]);
  if (mobile && loading && !loaded) return <div role="status" aria-label="正在加载数据"><H5ListSkeleton rows={3} /></div>;
  return <>
    {admin && !mobile && !loadError && <StatRow items={[
      { label: "人员总数", icon: <IndicatorArt kind="staff" />, kind: "count", amount: loaded ? rows.length : null },
      { label: "启用人员", icon: <IndicatorArt kind="activeStaff" />, kind: "count", amount: loaded ? filters.activeCount : null },
      { label: "团队数量", icon: <IndicatorArt kind="teams" />, kind: "count", amount: loaded?.teamCount ?? null },
    ]} />}
    <ListCard className="organization-panel settings-record-card h5-settings-cards" headingLevel={3}
      title={<>{mobile && <H5SettingsIcon name="team" size={21} />}已配置人员</>} extra={createButton}>
    <ErrorBanner error={loadError} onRetry={() => void reload()} retrying={loading} />
    {admin && loaded && !loadError && (loading ? <>
      <div className="user-access-preview" aria-disabled="true">权限体检</div>
      <div className="user-access-preview" aria-disabled="true">员工视角与权限检测</div>
    </> : <><UserAccessReview loaded={loaded} /><UserAccessSimulation loaded={loaded} /></>)}
    {loaded && !loadError && filters.controls}
    <DataTable<User> loadFailed={Boolean(loadError)}
      h5Summary={admin ? [...USER_SUMMARY, "is_active"] : USER_SUMMARY}
      className="ui-admin-table settings-summary-records"
      rows={filters.visible}
      loading={loading}
      retainResult={Boolean(loaded)}
      pagination={false}
      emptyText={loadError ? "用户数据不可用，请点击重新加载" : filters.filtered ? "没有匹配的人员" : "暂无用户"}
      columns={columns}
    />
    <UserCreateForm options={options} actions={actions} />
    {handover && loaded && admin && can("user.status") && <UserHandoverModal key={handover.user.id} {...handover}
      employees={loaded.rows} teams={loaded.teamById} mobile={mobile} close={() => setHandover(null)} reload={reload} />}
    <UserEditModal options={options} actions={actions} />
    <PasswordResetModal actions={actions} />
  </ListCard></>;
}
