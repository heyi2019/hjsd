import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { SettingsLeaveGuard } from "../../shared/SettingsLeaveGuard";

export function useOrganizationDraft(open: boolean, discard: () => void, pending: boolean, changed?: boolean) {
  const [modified, setModified] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const dirty = open && (changed ?? modified);
  useEffect(() => {
    if (!open) { setModified(false); setConfirm(false); }
  }, [open]);
  function cancel() {
    if (pending) return;
    if (dirty) setConfirm(true);
    else discard();
  }
  const guard = <>
    <SettingsLeaveGuard dirty={dirty} discard={discard} description="人员或团队资料尚未保存，离开后将丢失本次修改。" />
    <ConfirmDialog open={confirm && dirty} title="放弃未保存的修改？" danger
      description="放弃后无法恢复本次修改。" cancelText="继续编辑" okText="放弃修改"
      onCancel={() => setConfirm(false)} onConfirm={async () => { if (!pending) discard(); }} />
  </>;
  return { cancel, guard, onValuesChange: () => setModified(true) };
}

export function useRecordRevision<T extends { id: number; revision?: string }>(
  editing: T | null, rows: T[], reload: () => Promise<void>,
) {
  const open = Boolean(editing);
  useEffect(() => {
    if (!open) return;
    const refresh = () => { void reload(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [open, reload]);
  const current = rows.find(row => row.id === editing?.id);
  return Boolean(editing && (!current || current.revision !== editing.revision));
}
