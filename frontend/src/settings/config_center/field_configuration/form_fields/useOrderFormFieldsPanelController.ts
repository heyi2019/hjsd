import { useMemo } from "react";
import { buildGroupedScopeOptions, useFormScopes } from "./formScopes";
import { buildFieldChoices } from "./fieldChoices";
import type { OrderFormFieldsPanelProps } from "./OrderFormFieldsPanel.fragments";
import { buildOrderFormFieldColumns } from "./OrderFormFieldsPanel.columns";
import { renderOrderFormFieldEditorForm } from "./OrderFormFieldsPanel.editorForm";
import { useFieldConditionOptions } from "./useFieldConditionOptions";
import { useOrderFormFieldData } from "./useOrderFormFieldData";
import { useOrderFormFieldEditor } from "./useOrderFormFieldEditor";
import { useOrderFormFieldToggle } from "./useOrderFormFieldToggle";
import { useOrderFormSections } from "./sections/useOrderFormSections";

/** 组合字段列表、编辑器和板块配置。 */
export function useOrderFormFieldsPanelController({ initialScope, ...actions }: OrderFormFieldsPanelProps = {}) {
  const data = useOrderFormFieldData(initialScope);
  const { activeType, activeTypeRef, mountedRef, rows, setRows, setError, load, rowsReady, rowsReadyRef } = data;
  const { draft, editorError, createOpen, setCreateOpen, editorRef, triggerId, startEditing, submit, addPreset, saving, editor } =
    useOrderFormFieldEditor(data);
  const { editingId, editingField, condFieldKey, secondField } = editor;
  const references = useFieldConditionOptions(activeType, rows);
  const { conditionFor } = references;
  const { scopes } = useFormScopes();
  const groupedScopeOptions = useMemo(() => buildGroupedScopeOptions(scopes), [scopes]);
  const sections = useOrderFormSections({ activeType, activeTypeRef, mountedRef, rows, setRows, setError, load });
  const { orderedSectionOptions, sectionLabel, resetSection } = sections;
  const sectionReady = sections.sectionReady && rowsReady;
  const { configuredKeys, dependencyOptions, copyOptions } = useMemo(
    () => buildFieldChoices(rows, editingField?.field_key, sectionLabel),
    [rows, editingField?.field_key, sectionLabel],
  );

  const { toggleRequired, pendingIds, invalidate: invalidateToggle } = useOrderFormFieldToggle(activeType, load, setError);

  const changeScope = (code: string) => {
    if (code === activeTypeRef.current) return;
    draft.proceed(() => {
      editor.cancelEditing();
      invalidateToggle();
      resetSection();
      data.switchScope(code);
    });
  };

  const columns = buildOrderFormFieldColumns({
    ...references, triggerId, sectionLabel, pendingIds, toggleRequired, activeType,
    rowsReady, isRowsReady: () => rowsReadyRef.current, load, startEditing,
  });
  const editorForm = renderOrderFormFieldEditorForm({
    ...editor, ...actions, editorFormId: "order-form-field-editor", scope: activeType, saving,
    submit: (values) => rowsReadyRef.current ? submit(values) : undefined,
    sectionReady, orderedSectionOptions, dependencyOptions, copyOptions,
    triggerOptions: conditionFor(condFieldKey ?? "").options,
    secondOptions: secondField ? conditionFor(secondField).options : [],
  });

  return {
    editorError, confirm: draft.confirm, query: data.query, setQuery: data.setQuery, filtered: data.filtered,
    resetFilters: data.resetFilters, total: rows.length,
    ...sections, sectionReady, createOpen, setCreateOpen, triggerId, addPreset, configuredKeys,
    groupedScopeOptions, activeType, changeScope, editingId, editorRef, load, columns, editorForm, saving,
    hasPreview: data.hasPreview, rowsLoading: data.rowsLoading, rowsError: data.rowsError, visibleRows: data.visibleRows, error: data.error,
    sectionFilter: data.sectionFilter, setSectionFilter: data.setSectionFilter,
    activeFilter: data.activeFilter, setActiveFilter: data.setActiveFilter,
  };
}

export type OrderFormFieldsPanelController = ReturnType<typeof useOrderFormFieldsPanelController>;
