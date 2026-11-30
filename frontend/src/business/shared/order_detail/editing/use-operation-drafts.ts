import { useRef, useState } from "react";
import type { EmployeeOption } from "../../../../shared/api/types/org";
import type { OperationDraft } from "./editor-types";
import { defaultOperatorUserIds } from "./editor-utils";

/** 新增操作行的草稿只属于当前详情编辑会话。 */
export function useOperationDrafts(employees: EmployeeOption[], username: string, isSaving: () => boolean) {
  const [operationDrafts, setOperationDrafts] = useState<Record<string, OperationDraft>>({});
  const sequence = useRef(0);

  function clearOperationDrafts() {
    setOperationDrafts({});
  }

  function updateOperationDraft(key: string, changes: Partial<OperationDraft>) {
    if (isSaving()) return;
    setOperationDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? { occurred_at: "", form_extra: {} }), ...changes },
    }));
  }

  function addOperationDraft(operationType: NonNullable<OperationDraft["operation_type"]>) {
    if (isSaving()) return;
    sequence.current += 1;
    const key = `new:${operationType.toLowerCase()}:${sequence.current}`;
    setOperationDrafts((current) => ({
      ...current,
      [key]: {
        occurred_at: "",
        form_extra: {},
        operation_type: operationType,
        operator_user_ids: defaultOperatorUserIds(employees, username),
      },
    }));
  }

  function removeOperationDraft(key: string) {
    if (isSaving()) return;
    setOperationDrafts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  return { operationDrafts, clearOperationDrafts, updateOperationDraft, addOperationDraft, removeOperationDraft };
}
