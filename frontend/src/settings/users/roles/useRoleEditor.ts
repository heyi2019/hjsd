import { Form } from "antd";
import { useEffect, useState } from "react";
import { rolesApi, type ManagedRole } from "@/shared/api/roles.api";
import { useSession, type Permission } from "@/shared/state/session";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { requiredAdditions } from "../shared/permissionDependencies";
import { roleName, roleWarnings, fixedRole } from "./rolePermissionRules";

export function useRoleEditor(data: ManagedRole[] | undefined, assignablePermissions: Permission[],
  unavailable: boolean, reload: () => Promise<unknown>) {
  const { can } = useSession();
  const [form] = Form.useForm<{ name: string; permissions: string[] }>();
  const permissions = Form.useWatch("permissions", form) ?? [];
  const selected = new Set(permissions);
  const selectedCount = assignablePermissions.filter(code => selected.has(code)).length;
  const [editing, setEditing] = useState<ManagedRole | null>(null);
  const current = data?.find(item => item.code === editing?.code);
  const stale = Boolean(editing && data && (!current || current.revision !== editing.revision ||
    current.name !== editing.name || current.is_active !== editing.is_active ||
    current.permissions.length !== editing.permissions.length || current.permissions.some(code => !editing.permissions.includes(code))));
  const added = assignablePermissions.filter(code => selected.has(code) && !editing?.permissions.includes(code));
  const removed = assignablePermissions.filter(code => !selected.has(code) && editing?.permissions.includes(code));
  const [copySource, setCopySource] = useState<string | undefined>();
  const [open, setOpen] = useState(false);
  const action = useAsyncAction();
  const name = Form.useWatch("name", form);
  const { warnings, blockers } = roleWarnings(permissions, selected);
  const missing = requiredAdditions(selected);
  const allowed = new Set<string>(assignablePermissions);
  const restricted = editing?.permissions.some(code => !allowed.has(code)) || permissions.some(code => !allowed.has(code));
  const dirty = open && (added.length > 0 || removed.length > 0 || (name ?? "") !== (editing ? roleName(editing) : ""));
  const [discard, setDiscard] = useState<() => void>();
  const [review, setReview] = useState<"save" | "fill">();
  const session = useRequestSession(open ? editing?.code ?? "create" : null);
  const blocked = unavailable || stale || restricted || (editing && fixedRole(editing.code)) ||
    !can(editing ? "role.manage" : "role.create");
  const cannotFill = blocked || missing.some(code => !allowed.has(code));
  const cannotSave = blocked || blockers.length > 0;
  useEffect(() => {
    if (blocked) setReview(undefined);
  }, [blocked]);
  const close = () => {
    setOpen(false);
    setReview(undefined);
    form.resetFields();
    action.clearError();
  };
  const request = (next: () => void) => {
    if (action.isPending()) return;
    if (dirty) setDiscard(() => next);
    else next();
  };
  const begin = (role?: ManagedRole) => request(() => {
    action.clearError();
    setEditing(role ?? null);
    setCopySource(undefined);
    form.setFieldsValue({ name: role ? roleName(role) : "", permissions: (role?.permissions ?? []).filter(code => assignablePermissions.some(item => item === code)) });
    setOpen(true);
  });
  async function confirm() {
    if (review === "fill" && !cannotFill) {
      form.setFieldValue("permissions", [...permissions, ...missing]);
      setReview(undefined);
    } else if (review === "save" && !cannotSave && name?.trim()) {
      const token = session.start();
      await action.run(async () => {
        const payload = { name: name.trim(), permissions };
        if (editing) await rolesApi.update(editing.code, { ...payload, expected_revision: editing.revision });
        else await rolesApi.create(payload);
        if (!session.isCurrent(token)) return;
        close();
        await reload();
      });
    }
  }
  return { form, selected, selectedCount, editing, current, stale, added, removed, open, action,
    copySource, setCopySource, begin, name, warnings, blockers, missing, restricted, dirty,
    discard, setDiscard, review, setReview, cannotFill, cannotSave, close, request, confirm };
}
