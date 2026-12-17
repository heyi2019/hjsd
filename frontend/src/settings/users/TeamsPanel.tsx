import { actionGroupWidth } from "@/shared/lib/actionColumnWidth";
import { useOrganizationCreateEditor } from "./useOrganizationCreateEditor";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { useSession } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { appMessage } from "../../shared/ui/appFeedback";
import { Form, Input } from "antd";
import { ListCard } from "@/shared/ui/ListCard";
import { useCallback, useRef, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { teamsApi } from "../../shared/api/org.api";
import type { Team } from "../../shared/api/types/org";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, StatusTag } from "../../shared/ui";

export function TeamsPanel() {
  const [form] = Form.useForm();
  const load = useCallback(() => teamsApi.list(), []);
  const handleLoadError = useCallback((cause: { message: string }) => {
    appMessage.error(cause.message);
  }, []);
  const { data: loadedRows, loading, error, reload } = useSettingsResource(load, { onError: handleLoadError });
  useReferenceRefresh("teams", reload, true);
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
      await teamsApi.create(values);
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
  const columns: ColumnsType<Team> = [
    { title: "编码", dataIndex: "code" },
    { title: "团队名称", dataIndex: "name" },
    { title: "说明", dataIndex: "description" },
    { title: "状态", dataIndex: "is_active", render: (value: boolean) => <StatusTag status={value ? "ACTIVE" : "DISABLED"} label={value ? "启用" : "停用"} /> },
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth([44]), render: (_: unknown, team: Team) => <ConfirmButton
          permission="team.status"
          size="small"
          disabled={loading || Boolean(error) || (role !== "admin" && teamIds.includes(team.id))}
          title={team.is_active ? "停用该团队" : "启用该团队"}
          description={team.is_active ? "停用后团队成员的数据范围将受影响。" : "启用后恢复该团队的数据范围。"}
          danger={team.is_active}
          onConfirm={() => toggle(team)}
        >
          {team.is_active ? "停用" : "启用"}
        </ConfirmButton> },
  ];
  return <ListCard className="organization-panel settings-record-card" headingLevel={3} title={<>已配置团队<HelpHint label="团队">维护人员所属团队及其状态。</HelpHint></>} extra={createButton}>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    <DataTable<Team> loadFailed={Boolean(error)}
      h5Summary={["name", "is_active"]}
      className="ui-admin-table settings-summary-records"
      rows={rows}
      pagination={false}
      emptyText={error ? "团队数据不可用，请点击重新加载" : "暂无团队"}
      loading={loading}
      columns={arrange(columns.filter(column => column.key !== "actions" || mobile || can("team.status")))}
    />
    <div {...editorProps}><BusinessRegistrationForm className="settings-editor" form={form} layout="inline" onFinish={submit} disabled={creating}>
      <Form.Item name="name" label="团队名称" rules={[{ required: true, message: "请输入团队名称" }]}><Input ref={firstField} aria-label="团队名称" placeholder="团队名称" /></Form.Item>
      <Form.Item name="description" label="团队说明"><Input aria-label="团队说明" placeholder="说明（可选）" /></Form.Item>
      <PermissionButton permission="team.create" type="primary" htmlType="submit" loading={creating} disabled={loading || Boolean(error) || creating}>保存</PermissionButton>
      <PermissionButton permission="team.create" disabled={creating} onClick={() => { closeEditor(); form.resetFields(); }}>取消</PermissionButton>
    </BusinessRegistrationForm></div>
  </ListCard>;
}
