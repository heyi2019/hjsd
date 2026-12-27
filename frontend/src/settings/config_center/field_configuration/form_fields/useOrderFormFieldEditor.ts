import { Form } from "antd";
import { useMemo, useState } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import type { OrderFormField } from "@/shared/api/types/forms";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { fieldOptionRule, normalizeOptionItems, OPTION_FIELD_TYPES } from "./fieldOptionRules";
import type { FieldData } from "./useOrderFormFieldData";
import { useOrderFormFieldSave } from "./useOrderFormFieldSave";

export function useOrderFormFieldEditor({ activeType, rows, load, setError, rowsLoading }: FieldData) {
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
    scope: activeType, editingId, editingRevision, form, needsOptions, managedOptionField, load, setError,
    onSaved: () => { if (!mobile) setCreateOpen(false); setEditingId(null); form.resetFields(); },
  });

  const startEditing = (row: OrderFormField) => {
    invalidateEditor();
    if (!mobile) setCreateOpen(false);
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
    setEditingId(null);
    form.resetFields();
  };

  const { triggerId } = useInlineEditorFocus(mobile,
    editingId !== null ? `edit-${editingId}` : createOpen ? "create" : null, saving || rowsLoading, editorRef);
  return { createOpen, setCreateOpen, editorRef, triggerId, startEditing, submit, addPreset, saving,
    editor: { mobile, form, editingId, fixedLabelField, fieldType, editorFieldTypeOptions, editorSection,
      needsOptions, managedOptionField, secondField, secondOp, editingField, condFieldKey, condOp, cancelEditing } };
}
