import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useMountedRef } from "@/shared/hooks/useMountedRef";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { Form } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "../../../../shared/api/types/forms";
import { normalizeError } from "../../../../shared/api/client";
import { useOptionSet } from "../../../../shared/lib/optionSets";
import { buildGroupedScopeOptions, useFormScopes } from "./formScopes";
import { distinguishFieldLabels } from "../../shared/fieldOptionLabels";
import { useH5EditorFocus } from "@h5/shared/hooks/useH5EditorFocus";
import {
  FIXED_LABEL_FIELD_KEYS,
  isManagedOptionField,
  OPTION_FIELD_TYPES,
  normalizeOptionItems,
  type OrderFormFieldsPanelProps,
} from "./OrderFormFieldsPanel.fragments";
import { buildOrderFormFieldColumns } from "./OrderFormFieldsPanel.columns";
import { renderOrderFormFieldEditorForm } from "./OrderFormFieldsPanel.editorForm";
import { useOrderFormFieldSave } from "./useOrderFormFieldSave";
import { useOrderFormFieldToggle } from "./useOrderFormFieldToggle";
import { useOrderFormSections } from "./useOrderFormSections";
import { useFieldReferenceNames } from "./useFieldReferenceNames";

const LEAD_TYPE_FALLBACK: Array<{ value: string; label: string; disabled?: boolean }> = [
  { value: "FIND_ACCOUNT", label: "找号" },
  { value: "SELL_ACCOUNT", label: "卖号" },
  { value: "SPECIFIC_SEARCH", label: "指定搜索" },
];

/** 组合字段列表、编辑器和板块配置。 */
export function useOrderFormFieldsPanelController({
  initialScope,
  onConfigureGameTypes,
  onConfigureIntermediaryPlatforms,
  onConfigurePools,
  onConfigureCustomerSource,
}: OrderFormFieldsPanelProps = {}) {
  const [createOpen, setCreateOpen] = useState(false);
  const editorFormId = "order-form-field-editor";
  const { mobile, editorRef, focusEditor } = useH5EditorFocus<HTMLDivElement>();
  // 字段类型必须来自后端词典。
  const fieldTypeOptions = useOptionSet("FIELD_TYPE") ?? [];
  // 作用域清单以后端注册表为唯一事实源。
  const { scopes } = useFormScopes();
  const groupedScopeOptions = useMemo(() => buildGroupedScopeOptions(scopes), [scopes]);
  const [activeType, setActiveType] = useState<string>(
    initialScope ?? "HS",
  );
  const [rows, setRows] = useState<OrderFormField[]>([]);
  const [rowsLoading, setRowsLoading] = useState(true);
  const [rowsError, setRowsError] = useState<{ message: string; code?: string } | null>(null);
  const rowsReadyRef = useRef(false);
  const rowsReady = !rowsLoading && !rowsError;
  const { gameTypeNames, games, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames } = useFieldReferenceNames();
  const [editingRevision, setEditingRevision] = useState<string>();
  const [editingId, setEditingId] = useState<number | null>(null);
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [activeFilter, setActiveFilter] = useState<string>("ALL");
  const mountedRef = useMountedRef();
  const activeTypeRef = useRef(activeType);
  activeTypeRef.current = activeType;
  const editingField = rows.find((row) => row.id === editingId) ?? null;
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [form] = Form.useForm();
  const fieldType = Form.useWatch("field_type", form);
  const editorSection = Form.useWatch("section", form);
  const needsOptions = OPTION_FIELD_TYPES.includes(fieldType as string);
  // 加载期静态兜底：与后端 LeadType 枚举及前端 REQUEST_TYPE_LABEL 一致。
  const leadTypeOptions = useOptionSet("LEAD_TYPE") ?? LEAD_TYPE_FALLBACK;
  const managedOptionField = isManagedOptionField(activeType, editingField?.field_key ?? "");
  // 系统统一术语字段（如资金账户）：名称必须全站一致，配置中心只读展示、不可改名。
  const fixedLabelField = FIXED_LABEL_FIELD_KEYS.includes(editingField?.field_key ?? "");
  const editorFieldTypeOptions = editingField && managedOptionField
    ? [{ value: editingField.field_type, label: "联动选择（库内主数据）" }]
    : fieldTypeOptions;
  const condFieldKey = Form.useWatch("cond_field", form) as string | undefined;
  const secondField = Form.useWatch("second_field", form) as string | undefined;
  const secondOp = Form.useWatch("second_op", form) as string | undefined;
  const condOp = (Form.useWatch("cond_op", form) as string | undefined) ?? "eq";
  // 触发值候选取自依赖字段自身的选项；无选项时允许手输（tags 模式）。
  // 基础候选只保留「当前生效」的选项（过滤停用游戏/渠道与 disabled 字典项）；
  // 被停用/删除的历史触发值统一补回，避免编辑时 tags 显示为游离的原始编码。
  const conditionOptions = (field: string) => {
    let options: Array<{ value: string; label: string }> = [];
    let labelOf: (value: string) => string = (value) => value;
    if (field === "game_type" || field === "channel_region") {
      const activeGames = games.data.filter((game) => game.is_active);
      options = field === "game_type"
        ? activeGames.map((game) => ({ value: game.value, label: game.name }))
        : activeGames.flatMap((game) => game.channel_regions ?? []).map((region) => ({ value: region.value, label: region.label }));
      labelOf = field === "game_type" ? games.gameLabel : games.channelLabel;
    } else if (activeType === "LEAD" && field === "request_type") {
      const lead = leadTypeOptions ?? [];
      options = lead.filter((item) => !item.disabled);
      labelOf = (value) => lead.find((item) => item.value === value)?.label ?? value;
    } else {
      const managed: Record<string, Array<{ value: string; label: string; disabled?: boolean }>> = {
        intermediary_platform: intermediaryPlatformNames.options,
        intermediary_type: intermediaryTypeNames.options,
        compensation_type: compensationTypeNames.options,
      };
      const managedList = managed[field];
      if (managedList) {
        options = managedList.filter((item) => !item.disabled);
        labelOf = (value) => managedList.find((item) => item.value === value)?.label ?? value;
      } else {
        const rawOptions = normalizeOptionItems(rows.find((row) => row.field_key === field)?.options);
        options = rawOptions.filter((item) => !item.disabled);
        labelOf = (value) => rawOptions.find((item) => item.value === value)?.label ?? value;
      }
    }
    for (const row of rows) {
      for (const condition of [row.required_when, row.required_when?.second]) {
        if (condition?.field !== field) continue;
        for (const value of condition.values ?? []) {
          if (!options.some((option) => option.value === value)) options.push({ value, label: labelOf(value) });
        }
      }
    }
    return options;
  };
  const triggerOptions = conditionOptions(condFieldKey ?? "");
  const visibleRows = rows.filter((row) => (
    (sectionFilter === "ALL" || (row.section ?? "EXTRA") === sectionFilter) &&
    (activeFilter === "ALL" || (activeFilter === "ACTIVE" ? row.is_active : !row.is_active))
  ));
  const changeScope = (code: string) => {
    if (code === activeTypeRef.current) return;
    invalidateEditor();
    invalidateToggle();
    resetSection();
    activeTypeRef.current = code;
    rowsReadyRef.current = false;
    setRows([]);
    setRowsLoading(true);
    setRowsError(null);
    setError(null);
    setActiveType(code);
    setEditingId(null);
    setSectionFilter("ALL");
    setActiveFilter("ALL");
    form.resetFields();
  };

  // 切换业务类型会重新触发 load / loadSectionLabels；各自用独立请求序号丢弃过期
  // 响应，避免旧类型的数据后到覆盖新类型的字段与板块标题。
  const loadSeqRef = useLatestRequest();
  const load = useCallback(async (code: string) => {
    if (!mountedRef.current || activeTypeRef.current !== code) return;
    const seq = loadSeqRef.start();
    rowsReadyRef.current = false;
    setRowsLoading(true);
    try {
      const rows = await orderFormFieldsApi.list(code, true);
      if (!loadSeqRef.isCurrent(seq) || activeTypeRef.current !== code) return;
      if (!Array.isArray(rows)) throw new Error("字段配置数据不完整，请重新加载");
      setRows(rows);
      setRowsError(null);
      setError(null);
      rowsReadyRef.current = true;
    } catch (err) {
      if (loadSeqRef.isCurrent(seq) && activeTypeRef.current === code) setRowsError(normalizeError(err));
    } finally {
      if (mountedRef.current && loadSeqRef.isCurrent(seq) && activeTypeRef.current === code) setRowsLoading(false);
    }
  }, []);

  useEffect(() => () => {
    loadSeqRef.invalidate();
  }, []);

  useEffect(() => {
    void load(activeType);
  }, [activeType, load]);


  const { layoutEnabled, layoutDraft, setLayoutDraft, sectionError, sectionLoading, sectionSaving, sectionReady: sectionConfigReady,
    editingSectionValue, setEditingSectionValue, addingSection, setAddingSection,
    sectionDraft, setSectionDraft, sectionKeyInputRef, sectionLabelInputRef,
    orderedSectionOptions, sectionManagementRows, editSection, beginAddSection,
    saveSection, loadSectionLabels, resetSection } = useOrderFormSections({
      activeType, activeTypeRef, mountedRef, rows, setRows, setError, load,
    });
  const sectionReady = sectionConfigReady && rowsReady;
  const dependencyOptions = useMemo(() => distinguishFieldLabels(rows
    .filter((row) => row.is_active && !row.required_when?.hide_when_unmet && !row.required_when?.readonly_when_unmet && row.field_key !== editingField?.field_key)
    .map((row) => ({
      value: row.field_key,
      fieldKey: row.field_key,
      label: row.label.trim() || row.field_key,
      context: orderedSectionOptions.find(({ value }) => value === (row.section ?? "EXTRA"))?.label ?? "其他补充信息",
    }))), [rows, editingField?.field_key, orderedSectionOptions]);

  const { toggleRequired, pendingIds, invalidate: invalidateToggle } = useOrderFormFieldToggle(activeType, load, setError);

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
      options: activeType === "LEAD" && row.field_key === "request_type" ? [] : normalizeOptionItems(row.options),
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
  const columns = buildOrderFormFieldColumns({
    triggerId,
    orderedSectionOptions, pendingIds, toggleRequired, activeType, rows, conditionOptions,
    rowsReady, isRowsReady: () => rowsReadyRef.current,
    gameTypeNames, intermediaryPlatformNames, intermediaryTypeNames, compensationTypeNames,
    load, startEditing,
  });

  const editorForm = renderOrderFormFieldEditorForm({
    mobile, form, editorFormId, scope: activeType, submit: (values) => rowsReadyRef.current ? submit(values) : undefined, editingId, fixedLabelField, saving,
    sectionReady,
    fieldType, editorFieldTypeOptions, orderedSectionOptions, editorSection,
    needsOptions, managedOptionField,
    onConfigureGameTypes, onConfigureIntermediaryPlatforms, onConfigurePools, onConfigureCustomerSource,
    secondField, secondOp, secondOptions: secondField ? conditionOptions(secondField) : [],
    copyOptions: dependencyOptions.filter(({ value }) => rows.some((row) => row.field_key === value && row.is_custom && row.field_type === "TEXT")),
    editingField, condFieldKey, dependencyOptions, triggerOptions, condOp, cancelEditing,
  });

  return {
    createOpen, setCreateOpen, triggerId,
    rows, addPreset, configuredKeys: new Set(rows.map(row => row.field_key)),
    layoutEnabled, layoutDraft, setLayoutDraft,
    groupedScopeOptions,
    activeType,
    changeScope,
    rowsLoading,
    rowsError,
    editingId,
    editorRef,
    sectionFilter,
    setSectionFilter,
    activeFilter,
    setActiveFilter,
    sectionError,
    sectionLoading,
    sectionSaving,
    sectionReady,
    editingSectionValue,
    setEditingSectionValue,
    addingSection,
    setAddingSection,
    error,
    sectionDraft,
    setSectionDraft,
    sectionKeyInputRef,
    sectionLabelInputRef,
    orderedSectionOptions,
    visibleRows,
    sectionManagementRows,
    editSection,
    beginAddSection,
    saveSection,
    load,
    loadSectionLabels,
    columns,
    editorForm,
    saving,
  };
}

export type OrderFormFieldsPanelController = ReturnType<typeof useOrderFormFieldsPanelController>;
