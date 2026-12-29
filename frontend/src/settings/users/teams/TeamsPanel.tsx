import { TeamOutlined } from "@ant-design/icons";
import "./TeamsPanel.css";
import { GuestInvitation } from "./GuestInvitation";
import { TeamGrantsModal } from "./TeamGrantsModal";
import { TeamProfileFields, teamPayload, teamTypes } from "./TeamProfileFields";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { BusinessRegistrationModal, BusinessRegistrationSection } from "@/shared/ui";
import { actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useOrganizationCreateEditor } from "../shared/useOrganizationCreateEditor";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useSession } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { appMessage } from "@/shared/ui/appFeedback";
import { Form, Input, Space } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useCallback, useRef, useState } from "react";
import { normalizeError } from "@/shared/api/client";
import { teamsApi } from "@/shared/api/org.api";
import type { Team } from "@/shared/api/types/org";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { useReferenceRefresh } from "@/shared/hooks/useReferenceRefresh";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, StatusTag } from "@/shared/ui";

export function TeamsPanel() {
  const [form] = Form.useForm();
  const load = useCallback(() => teamsApi.list({ fresh: true }), []);
  const handleLoadError = useCallback((cause: { message: string }) => {
    appMessage.error(cause.message);
  }, []);
  const { data: loadedRows, loading, error, reload } = useSettingsResource(load, { onError: handleLoadError });
  useReferenceRefresh("teams", reload, true);
  useReferenceRefresh("employees", reload, true);
  const rows = loadedRows ?? [];
  const createInFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const { mobile, firstField, closeEditor, createButton, editorProps } = useOrganizationCreateEditor(
    "新增团队", { permission: "team.create", loading, creating, unavailable: Boolean(error) },
  );
  const submit = async (values: Record<string, string>) => {
    if (createInFlight.current || loading || error) return;
    createInFlight.current = true;
    setCreating(true);
    try {
      await teamsApi.create(teamPayload(values));
      appMessage.success("团队已创建");
      form.resetFields();
      closeEditor();
      await reload();
    } catch (err) { appMessage.error(normalizeError(err).message); }
    finally { createInFlight.current = false; setCreating(false); }
  };
  const toggle = async (team: Team) => { try { await teamsApi.update(team.id, { expected_revision: team.revision, is_active: !team.is_active }); appMessage.success(team.is_active ? "团队已停用" : "团队已启用"); await reload(); } catch (err) { appMessage.error(normalizeError(err).message); } };
  const { can, role, teamIds } = useSession();
  const { arrange } = useListViewColumns("TEAMS", !mobile);
  const admin = role === "admin" || role === "custom_super_admin";
  const [grantTeam, setGrantTeam] = useState<Team | null>(null);
  const [editing, setEditing] = useState<Team | null>(null);
  const [editForm] = Form.useForm();
  const edit = useAsyncAction();
  const session = useRequestSession(editing?.id);
  const save = (values: Record<string, unknown>) => edit.run(async () => {
    if (!editing) return;
    const token = session.start();
    await teamsApi.update(editing.id, { ...teamPayload(values), expected_revision: editing.revision });
    if (!session.isCurrent(token)) return;
    setEditing(null);
    appMessage.success("团队资料已更新");
    await reload();
  });
  const columns: ColumnsType<Team> = [
    { title: "团队名称", dataIndex: "name" },
    { title: "团队类型", dataIndex: "team_type", render: (_, row) => teamTypes[row.team_type ?? "SELF"] },
    { title: "负责人", dataIndex: "contact_name", render: value => value || "—" },
    { title: "在职人数 / 上限", dataIndex: "member_count", render: (_, row) => [row.member_count ?? 0, row.member_limit ?? "不限"].join(" / ") },
    { title: "有效期", dataIndex: "expires_on", render: value => value || "永久" },
    { title: "说明", dataIndex: "description" },
    { title: "状态", dataIndex: "is_active", render: (value: boolean) => <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "启用" : "停用"} /> },
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth(admin ? [44, 44, 44] : [44]), render: (_: unknown, team: Team) => <Space>
        {admin && <PermissionButton permission="team.status" size="small" disabled={loading || Boolean(error) || creating} onClick={() => {
          edit.clearError();
          setEditing(team);
          editForm.setFieldsValue({ ...team, team_type: team.team_type ?? "SELF" });
        }}>编辑</PermissionButton>}
        {admin && <PermissionButton permission="team.status" size="small"
          disabled={loading || Boolean(error) || creating} onClick={() => setGrantTeam(team)}>授权</PermissionButton>}
        <ConfirmButton
          permission="team.status"
          size="small"
          disabled={loading || Boolean(error) || (!admin && teamIds.includes(team.id))}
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
    <DataTable<Team> loadFailed={Boolean(error)}
      h5Summary={["name", "is_active"]}
      className="ui-admin-table settings-summary-records"
      rows={rows}
      pagination={false}
      emptyText={error ? "团队数据不可用，请点击重新加载" : "暂无团队"}
      loading={loading}
      columns={arrange(columns.filter(column => {
        if (column.key === "actions") return admin || can("team.status");
        return admin || !("dataIndex" in column && ["contact_name", "member_count"].includes(String(column.dataIndex)));
      }))}
    />
    <div {...editorProps}><BusinessRegistrationForm fixedPurpose="configuration" className="settings-editor" form={form} layout="inline" onFinish={submit} disabled={creating}>
      <Form.Item name="name" label="团队名称" rules={[{ required: true, message: "请输入团队名称" }]}><Input ref={firstField} aria-label="团队名称" /></Form.Item>
      {admin && <TeamProfileFields />}
      <Form.Item name="description" label="团队说明"><Input aria-label="团队说明" placeholder="说明（可选）" /></Form.Item>
      <PermissionButton permission="team.create" type="primary" htmlType="submit" loading={creating} disabled={loading || Boolean(error) || creating}>保存</PermissionButton>
      <PermissionButton permission="team.create" disabled={creating} onClick={() => { closeEditor(); form.resetFields(); }}>取消</PermissionButton>
    </BusinessRegistrationForm></div>
    {admin && grantTeam && <TeamGrantsModal key={grantTeam.id} team={grantTeam}
      close={() => setGrantTeam(null)} reload={reload} />}
    <BusinessRegistrationModal title="编辑团队"
      desktopPresentation={{ icon: <TeamOutlined aria-hidden /> }} open={Boolean(editing) && admin} fieldCount={6}
      wrapClassName={mobile ? undefined : "settings-overlay"} destroyOnHidden
      afterOpenChange={visible => { if (visible && !mobile) editForm.focusField("name"); }}
      onCancel={() => { if (!edit.isPending()) setEditing(null); }}
      onOk={() => editForm.submit()} confirmLoading={edit.pending}
      formProps={{ fixedPurpose: "configuration", name: "editTeam", form: editForm, onFinish: save, disabled: edit.pending, preserve: false }}
      renderContent={content => <><ErrorBanner error={edit.error} />{content}</>}>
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
