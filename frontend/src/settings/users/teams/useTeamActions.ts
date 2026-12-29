import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useOrganizationCreateEditor } from "../shared/useOrganizationCreateEditor";
import { useSession } from "@/shared/state/session";
import { appMessage } from "@/shared/ui/appFeedback";
import { useCallback, useRef, useState } from "react";
import { normalizeError } from "@/shared/api/client";
import { teamsApi } from "@/shared/api/org.api";
import type { Team } from "@/shared/api/types/org";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { useReferenceRefresh } from "@/shared/hooks/useReferenceRefresh";
import { Form } from "antd";
import { teamPayload } from "./TeamProfileFields";
import { useRecordRevision } from "../shared/useOrganizationDraft";

export function useTeamActions() {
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
    if (!can("team.create") || createInFlight.current || loading || error) return;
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
  const admin = role === "admin" || role === "custom_super_admin";
  const [grantTeam, setGrantTeam] = useState<Team | null>(null);
  const [editing, setEditing] = useState<Team | null>(null);
  const [editForm] = Form.useForm();
  const edit = useAsyncAction();
  const session = useRequestSession(editing?.id);
  const stale = useRecordRevision(editing ?? grantTeam, rows, reload);
  const blocked = stale || loading || Boolean(error) || !admin || !can("team.status");
  const save = (values: Record<string, unknown>) => edit.run(async () => {
    if (!editing || blocked) return;
    const token = session.start();
    await teamsApi.update(editing.id, { ...teamPayload(values), expected_revision: editing.revision });
    if (!session.isCurrent(token)) return;
    setEditing(null);
    appMessage.success("团队资料已更新");
    await reload();
  });
  return { form, rows, loading, error, reload, creating, mobile, firstField, closeEditor,
    createButton, editorProps, submit, toggle, can, teamIds, admin, grantTeam, setGrantTeam,
    editing, setEditing, editForm, edit, save, stale, blocked };
}
