import { useOrganizationDraft } from "../shared/useOrganizationDraft";
import { SafetyCertificateOutlined } from "@ant-design/icons";
import { Alert, Checkbox, Radio, Space } from "antd";
import { useState } from "react";
import { teamsApi } from "@/shared/api/org.api";
import { rolesApi } from "@/shared/api/roles.api";
import type { Team } from "@/shared/api/types/org";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { PERMISSION_LABEL } from "@/shared/lib/labels";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, Select } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import "./TeamGrantsModal.css";

async function loadCatalog() {
  const [modules, roles] = await Promise.all([teamsApi.modules(), rolesApi.list()]);
  return { modules, roles: roles.filter(role => role.code !== "ADMIN" && role.code !== "CUSTOM_SUPER_ADMIN" && role.is_active !== false) };
}

type Props = { blocked: boolean; stale: boolean; team: Team; close: () => void; reload: () => Promise<void> };

export function TeamGrantsModal({ team, close, reload, blocked: locked, stale }: Props) {
  const catalog = useSettingsResource(loadCatalog);
  const modules = catalog.data?.modules ?? [];
  const roles = catalog.data?.roles ?? [];
  const [restricted, setRestricted] = useState(team.enabled_modules != null);
  const [selection, setSelection] = useState(team.enabled_modules ?? null);
  const [roleCode, setRoleCode] = useState<string>();
  const selected = selection ?? modules.map(item => item.key);
  const role = roles.find(item => item.code === roleCode) ?? roles[0];
  const enabled = new Set(["account.self", "release.read",
    ...modules.filter(item => selected.includes(item.key)).flatMap(item => item.permissions)]);
  const blocked = restricted ? role?.permissions.filter(code => !team.is_active
    ? !["account.self", "release.read"].includes(code) : !enabled.has(code)) ?? [] : [];
  const kept = role?.permissions.filter(code => !blocked.includes(code)) ?? [];
  const labels = (codes: string[]) => codes.map(code => PERMISSION_LABEL[code] ?? code).join("、") || "无";
  const action = useAsyncAction();
  const session = useRequestSession(team.id);
  const unavailable = locked || catalog.loading || Boolean(catalog.error) || !modules.length || !team.revision;
  const save = () => action.run(async () => {
    if (unavailable) return;
    const token = session.start();
    await teamsApi.update(team.id, { expected_revision: team.revision, enabled_modules: restricted ? selected : null });
    if (!session.isCurrent(token)) return;
    appMessage.success("团队功能授权已更新");
    close();
    await reload();
  });
  const dirty = restricted !== (team.enabled_modules != null) || (restricted &&
    (selected.length !== team.enabled_modules?.length || selected.some(key => !team.enabled_modules?.includes(key))));
  const draft = useOrganizationDraft(true, close, action.pending, dirty);
  return <>{draft.guard}<BusinessActionModal open title={team.name + " · 功能授权"}
    desktopPresentation={{ icon: <SafetyCertificateOutlined aria-hidden /> }} width={720} okText="保存授权"
    onCancel={draft.cancel} onOk={save}
    confirmLoading={action.pending} okButtonProps={{ disabled: unavailable || action.pending }}>
    <div className="team-grants">
      <ErrorBanner error={catalog.error} onRetry={() => void catalog.reload()} retrying={catalog.loading} />
      <ErrorBanner error={action.error} />
      {stale && <Alert type="error" message="团队授权已变化，请取消并重新打开授权。" />}
      <div>团队只能限制角色已有的权限。多团队成员须同时满足各团队限制，平台管理员不受限。</div>
      <Radio.Group value={restricted} disabled={unavailable || action.pending}
        onChange={event => setRestricted(event.target.value)}>
        <Radio value={false}>沿用角色权限</Radio>
        <Radio value={true}>指定开放功能</Radio>
      </Radio.Group>
      {restricted && <>
        <Checkbox disabled={action.pending || unavailable} checked={selected.length === modules.length}
          indeterminate={selected.length > 0 && selected.length < modules.length}
          onChange={event => setSelection(event.target.checked ? modules.map(item => item.key) : [])}>
          全选（{selected.length} / {modules.length}）
        </Checkbox>
        <Checkbox.Group className="team-grants-options" disabled={action.pending || unavailable}
          value={selected} onChange={keys => setSelection(keys.map(String))}
          options={modules.map(item => ({ value: item.key, label: item.label }))} />
        {(!selected.length || !team.is_active) && <Alert type="warning" showIcon
          message={team.is_active ? "未选择功能，仅保留角色已有的个人与版本权限。" : "团队已停用，指定授权将在启用后生效。"} />}
      </>}
      <Space wrap>
        <strong>本团队角色预览</strong>
        <Select aria-label="预览角色" className="ui-control-min-180" loading={catalog.loading}
          value={role?.code} onChange={setRoleCode} options={roles.map(item => ({ value: item.code, label: item.name }))} />
      </Space>
      {role && <div className="team-grants-preview">
        <div>限制 {blocked.length} 项 · {labels(blocked)}</div>
        <div>保留 {kept.length} 项 · {labels(kept)}</div>
      </div>}
    </div>
  </BusinessActionModal></>;
}
