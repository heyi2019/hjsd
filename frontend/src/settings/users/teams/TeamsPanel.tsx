import { TeamOutlined } from "@ant-design/icons";
import "./TeamsPanel.css";
import { GuestInvitation } from "./GuestInvitation";
import { TeamGrantsModal } from "./TeamGrantsModal";
import { TeamProfileFields, teamTypes } from "./TeamProfileFields";
import { BusinessRegistrationModal, BusinessRegistrationSection } from "@/shared/ui";
import { actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { ColumnsType } from "antd/es/table";
import { Alert, Form, Input, Space } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import type { Team } from "@/shared/api/types/org";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, StatusTag } from "@/shared/ui";

import { useTeamActions } from "./useTeamActions";
import { useOrganizationFilters } from "../shared/useOrganizationFilters";
import { useOrganizationDraft } from "../shared/useOrganizationDraft";

export function TeamsPanel() {
  const { form, rows, loading, error, reload, creating, mobile, firstField, closeEditor,
    createButton, editorProps, submit, toggle, can, teamIds, admin, grantTeam, setGrantTeam,
    editing, setEditing, editForm, edit, save, stale, blocked } = useTeamActions();
  const { arrange } = useListViewColumns("TEAMS", !mobile);
  const filters = useOrganizationFilters(rows, false);
  const createDraft = useOrganizationDraft(!editorProps.hidden, () => { closeEditor(); form.resetFields(); }, creating);
  const editDraft = useOrganizationDraft(Boolean(editing), () => setEditing(null), edit.pending);
  const columns: ColumnsType<Team> = [
    { title: "团队名称", dataIndex: "name" },
    { title: "团队类型", dataIndex: "team_type", render: (_, row) => teamTypes[row.team_type ?? "SELF"] },
    { title: "负责人", dataIndex: "contact_name", render: value => value || "—" },
    { title: "在职人数 / 上限", dataIndex: "member_count", render: (_, row) => [row.member_count ?? 0, row.member_limit ?? "不限"].join(" / ") },
    { title: "有效期", dataIndex: "expires_on", render: value => value || "永久" },
    { title: "说明", dataIndex: "description" },
    { title: "状态", dataIndex: "is_active", render: (value: boolean) => <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "启用" : "停用"} /> },
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth(admin ? [44, 44, 44] : [44]), render: (_: unknown, team: Team) => <Space>
        {admin && <PermissionButton permission="team.status" size="small" disabled={loading || Boolean(error) || !editorProps.hidden} onClick={() => {
          edit.clearError();
          setEditing(team);
          editForm.setFieldsValue({ ...team, team_type: team.team_type ?? "SELF" });
        }}>编辑</PermissionButton>}
        {admin && <PermissionButton permission="team.status" size="small"
          disabled={loading || Boolean(error) || !editorProps.hidden} onClick={() => setGrantTeam(team)}>授权</PermissionButton>}
        <ConfirmButton
          permission="team.status"
          size="small"
          disabled={loading || Boolean(error) || !editorProps.hidden || (!admin && teamIds.includes(team.id))}
          title={team.is_active ? "停用该团队" : "启用该团队"}
          description={team.is_active ? "停用后团队成员的数据范围将受影响。" : "启用后恢复该团队的数据范围。"}
          okText={team.is_active ? "确认停用" : "确认启用"}
          danger={team.is_active}
          onConfirm={() => toggle(team)}
        >
          {team.is_active ? "停用" : "启用"}
        </ConfirmButton></Space> },
  ];
  return <ListCard className="organization-panel settings-record-card" headingLevel={3} title={<><HelpHint label="团队" text="已配置团队">维护人员所属团队及其状态。</HelpHint></>} extra={<Space wrap>{admin && <GuestInvitation />}{(admin || teamIds.length === 0) && createButton}</Space>}>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    {createDraft.guard}
    {editDraft.guard}
    {!error && filters.controls}
    <DataTable<Team> loadFailed={Boolean(error)}
      h5Summary={admin ? ["name", "is_active", "member_count"] : ["name", "is_active"]}
      className="ui-admin-table settings-summary-records"
      rows={filters.visible}
      pagination={false}
      emptyText={error ? "团队数据不可用，请点击重新加载" : filters.filtered ? "没有匹配的团队" : "暂无团队"}
      loading={loading}
      columns={arrange(columns.filter(column => {
        if (column.key === "actions") return admin || can("team.status");
        return admin || !("dataIndex" in column && ["contact_name", "member_count"].includes(String(column.dataIndex)));
      }))}
    />
    <div {...editorProps}><BusinessRegistrationForm fixedPurpose="configuration" className="settings-editor" form={form} layout="inline" onValuesChange={createDraft.onValuesChange} onFinish={submit} disabled={creating}>
      <Form.Item name="name" label="团队名称" rules={[{ required: true, message: "请输入团队名称" }]}><Input ref={firstField} aria-label="团队名称" /></Form.Item>
      {admin && <TeamProfileFields />}
      <Form.Item name="description" label="团队说明"><Input aria-label="团队说明" placeholder="说明（可选）" /></Form.Item>
      <div className="organization-submit"><PermissionButton permission="team.create" type="primary" htmlType="submit" loading={creating} disabled={loading || Boolean(error) || creating}>保存</PermissionButton>
      <PermissionButton permission="team.create" disabled={creating} onClick={createDraft.cancel}>取消</PermissionButton></div>
    </BusinessRegistrationForm></div>
    {admin && grantTeam && <TeamGrantsModal key={grantTeam.id} team={grantTeam} blocked={blocked} stale={stale}
      close={() => setGrantTeam(null)} reload={reload} />}
    <BusinessRegistrationModal ownDiscardCheck title="编辑团队"
      desktopPresentation={{ icon: <TeamOutlined aria-hidden /> }} open={Boolean(editing) && admin} fieldCount={6}
      wrapClassName={mobile ? "settings-config-edit" : "settings-overlay"} destroyOnHidden
      afterOpenChange={visible => { if (visible && !mobile) editForm.focusField("name"); }}
      onCancel={editDraft.cancel} okButtonProps={{ disabled: blocked || edit.pending }}
      onOk={() => editForm.submit()} confirmLoading={edit.pending}
      formProps={{ fixedPurpose: "configuration", name: "editTeam", form: editForm, onFinish: save, onValuesChange: editDraft.onValuesChange, disabled: edit.pending, preserve: false }}
      renderContent={content => <><ErrorBanner error={edit.error ?? error} />{stale && <Alert type="error" message="团队资料已变化，请取消并重新打开编辑。" />}{content}</>}>
      <BusinessRegistrationSection title="团队资料">
        <Form.Item name="name" label="团队名称" rules={[{ required: true, whitespace: true, message: "请输入团队名称" }]}>
          <Input maxLength={128} />
        </Form.Item>
        <TeamProfileFields />
        <Form.Item name="description" label="团队说明" className={mobile ? undefined : "team-description"}><Input.TextArea rows={2} /></Form.Item>
      </BusinessRegistrationSection>
    </BusinessRegistrationModal>
  </ListCard>;
}
