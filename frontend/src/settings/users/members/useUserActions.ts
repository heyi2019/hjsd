import { useRecordRevision } from "../shared/useOrganizationDraft";
import { Form } from "antd";
import { useCallback, useRef, useState } from "react";
import { errorMessage, normalizeError } from "@/shared/api/client";
import { usersApi } from "@/shared/api/org.api";
import type { ManagedUser as User } from "@/shared/api/types/org";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { appMessage } from "@/shared/ui/appFeedback";
import { useOrganizationCreateEditor } from "../shared/useOrganizationCreateEditor";
import { handoverGroups, type HandoverRequest } from "./userHandover";
import { editableFields } from "./userFormFields";
import type { UserOptions } from "./useUserOptions";

export function useUserActions({ admin, can, role, form, loaded, loading, loadError, reload }: UserOptions) {
  const [editForm] = Form.useForm();
  const [resetForm] = Form.useForm();
  const [handover, setHandover] = useState<HandoverRequest | null>(null);
  const toggleSession = useRequestSession(role);
  const [editing, setEditing] = useState<User | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);
  const stale = useRecordRevision(editing, loaded?.rows ?? [], reload);
  const editBlocked = stale || loading || Boolean(loadError) || !can("user.update");
  const editSession = useRequestSession(editing?.id ?? null);
  const resetSession = useRequestSession(resetting?.id ?? null);
  const editAction = useAsyncAction();
  const resetAction = useAsyncAction();
  const createInFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const { mobile, firstField, closeEditor, createButton, editorProps } = useOrganizationCreateEditor(
    "新增用户", { loading, creating, unavailable: !loaded || Boolean(loadError) },
  );
  const submit = async (values: Record<string, string>) => {
    if (!can("user.manage") || createInFlight.current || loading || loadError || !loaded) return;
    createInFlight.current = true;
    setCreating(true);
    try { await usersApi.create(values); appMessage.success("用户已创建"); form.resetFields(); closeEditor(); await reload(); }
    catch (err) { appMessage.error(errorMessage(err)); }
    finally { createInFlight.current = false; setCreating(false); }
  };
  const updateUser = async (values: ReturnType<typeof editableFields>) => {
    if (!editing || editBlocked) return;
    await editAction.run(async () => {
      const token = editSession.start();
      const original = editableFields(editing);
      const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(original[key as keyof typeof original])));
      await usersApi.update(editing.id, { ...(admin ? changed : { display_name: values.display_name }), expected_revision: editing.revision });
      if (!editSession.isCurrent(token)) return;
      appMessage.success("用户信息已更新");
      setEditing(null);
      await reload();
    });
  };
  const resetPassword = async (values: { password: string }) => {
    if (!resetting || !can("user.reset-password") || (!admin && !resetting.can_reset_password)) return;
    await resetAction.run(async () => {
      const token = resetSession.start();
      await usersApi.resetPassword(resetting.id, values.password);
      if (!resetSession.isCurrent(token)) return;
      appMessage.success("密码已重置，下次登录需修改");
      setResetting(null);
      resetForm.resetFields();
    });
  };
  const toggleUser = useCallback(async (user: User) => {
    if (!can("user.status") || (!admin && !user.can_change_status)) return;
    const token = toggleSession.start();
    try {
      await usersApi.update(user.id, { expected_revision: user.revision, is_active: !user.is_active });
      if (!toggleSession.isCurrent(token)) return;
      appMessage.success(user.is_active ? "用户已停用" : "用户已启用");
      await reload();
    } catch (err) {
      if (!toggleSession.isCurrent(token)) return;
      const { message, details } = normalizeError(err);
      const groups = handoverGroups(details);
      if (user.is_active && groups && admin) setHandover({ user, groups });
      else appMessage.error(groups ? "该账号有待交接订单，请联系管理员办理停用" : message);
    }
  }, [admin, can, reload, toggleSession]);
  return {
    editForm, editing, setEditing, editAction, updateUser, stale, editBlocked,
    resetForm, resetting, setResetting, resetAction, resetPassword,
    mobile, firstField, closeEditor, createButton, editorProps, creating, submit,
    handover, setHandover, toggleUser,
  };
}

export type UserActions = ReturnType<typeof useUserActions>;
