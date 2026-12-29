import { useConfigDraft } from "../../useConfigDraft";
import { Form } from "antd";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import type { OrderFormField } from "@/shared/api/types/forms";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { fieldOptionRule, normalizeOptionItems, OPTION_FIELD_TYPES } from "./fieldOptionRules";
import type { FieldData } from "./useOrderFormFieldData";
import { useOrderFormFieldSave } from "./useOrderFormFieldSave";

export function useOrderFormFieldEditor({ activeType, rows, load, setError, matches, resetFilters, rowsLoading }: FieldData) {
  const draft = useConfigDraft("表单字段");
  const [editorError, setEditorError] = useState<FieldData["error"]>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { mobile, editorRef, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  // 字段类型必须来自后端词典。
  const fieldTypeOptions = useOptionSet("FIELD_TYPE") ?? [];
  const [editingRevision, setEditingRevision] = useState<string>();
  const [editingId, setEditingId] = useState<number | null>(null);
  const editingField = useMemo(() => editingId === null ? null : rows.find(row => row.id === editingId) ?? null,
    [rows, editingId]);
  const [form] = Form.useForm();
  const fieldType = Form.useWatch("field_type", form);
  const editorSection = Form.useWatch("section", form);
  const needsOptions = OPTION_FIELD_TYPES.includes(fieldType as string);
  const rule = fieldOptionRule(activeType, editingField?.field_key ?? "");
  const managedOptionField = !!rule;
  const fixedLabelField = !!rule?.fixedLabel;
  const editorFieldTypeOptions = editingField && managedOptionField
    ? [{ value: editingField.field_type, label: "联动选择（库内主数据）" }]
    : fieldTypeOptions;
  const condFieldKey = Form.useWatch("cond_field", form) as string | undefined;
  const secondField = Form.useWatch("second_field", form) as string | undefined;
  const secondOp = Form.useWatch("second_op", form) as string | undefined;
  const condOp = (Form.useWatch("cond_op", form) as string | undefined) ?? "eq";
  const { submit, addPreset, saving, invalidate: invalidateEditor } = useOrderFormFieldSave({
    scope: activeType, editingId, editingRevision, form, needsOptions, managedOptionField, load,
    setError: editingId !== null || createOpen ? setEditorError : setError,
    onSaved: () => {
      // 改名或移动板块后，只有原筛选会隐藏此字段时才解除筛选。
      if (editingField && !matches({ ...editingField, ...form.getFieldsValue(["label", "section"]) })) resetFilters();
      draft.clear();
      setCreateOpen(false);
      setEditingId(null);
      form.resetFields();
    },
  });

  const startEditing = (row: OrderFormField) => {
    invalidateEditor();
    setEditorError(null);
    draft.clear();
    setCreateOpen(false);
    setEditingRevision(row.revision);
    setEditingId(row.id);
    form.setFieldsValue({
      label: row.label,
      field_type: row.field_type,
      options: fieldOptionRule(activeType, row.field_key)?.source === "lead" ? [] : normalizeOptionItems(row.options),
      required: Boolean(row.required),
      column_span: row.input_rules?.column_span ?? undefined,
      confirm_on_create: row.input_rules?.confirm_on_create ?? undefined,
      max_length: row.input_rules?.max_length ?? undefined,
      copy_from: row.input_rules?.copy_from ?? undefined,
      second_field: row.required_when?.second?.field,
      second_op: row.required_when?.second?.op ?? "filled",
      second_values: row.required_when?.second?.values ?? [],
      condition_join: row.required_when?.join ?? "all",
      input_hint: row.input_rules?.hint ?? undefined,
      minimum: row.input_rules?.minimum ?? undefined,
      maximum: row.input_rules?.maximum ?? undefined,
      readonly_when_unmet: Boolean(row.required_when?.readonly_when_unmet),
      hide_when_unmet: Boolean(row.required_when?.hide_when_unmet),
      cond_field: row.required_when?.field,
      cond_op: row.required_when?.op ?? "eq",
      cond_values: row.required_when?.values ?? [],
      sort_order: row.sort_order,
      section: row.section ?? "EXTRA",
      flow_direction: row.flow_direction ?? undefined,
      override_allowed: row.override_allowed ?? true,
    });
    focusEditor();
  };

  const cancelEditing = () => {
    invalidateEditor();
    setEditorError(null);
    draft.clear();
    setCreateOpen(false);
    setEditingId(null);
    form.resetFields();
  };

  const { triggerId: desktopId } = useInlineEditorFocus(mobile,
    editingId !== null ? `edit-${editingId}` : createOpen ? "create" : null, saving || rowsLoading, editorRef);
  const prefix = useId();
  const triggerId = (key: string) => mobile ? prefix + "-" + key : desktopId(key);
  const previous = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!mobile) { previous.current = null; return; }
    if (editingId !== null || createOpen) {
      previous.current = editingId !== null ? "edit-" + editingId : "create";
    } else if (!saving && !rowsLoading && previous.current) {
      const button = document.getElementById(prefix + "-" + previous.current);
      previous.current = null;
      if (document.activeElement !== document.body) return;
      button?.focus({ preventScroll: true });
      button?.scrollIntoView?.({ block: "nearest" });
    }
  }, [editingId, createOpen, mobile, prefix, saving, rowsLoading]);
  return { draft, editorError, createOpen, setCreateOpen: (open: boolean) => {
    if (!open) return cancelEditing();
    if (createOpen) return focusEditor();
    draft.proceed(() => { cancelEditing(); setCreateOpen(true); focusEditor(); });
  }, editorRef, triggerId, startEditing: (row: OrderFormField) => {
    if (editingId === row.id) return focusEditor();
    draft.proceed(() => startEditing(row));
  }, submit, addPreset, saving,
    editor: { modified: draft.modified, proceed: draft.proceed, mobile, form, editingId, fixedLabelField, fieldType, editorFieldTypeOptions, editorSection,
      needsOptions, managedOptionField, secondField, secondOp, editingField, condFieldKey, condOp, cancelEditing } };
}
