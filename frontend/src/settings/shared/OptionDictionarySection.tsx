import { moveAdjacent } from "@/shared/lib/moveAdjacent";
import { actionGroupWidth } from "@/shared/lib/lists/actionColumnWidth";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useSession } from "@/shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CfgItem } from "@/shared/forms/configurable-field/items";
import { FieldConfigScope } from "@/shared/forms/configurable-field/context";
import { appMessage } from "@/shared/ui/appFeedback";
import { Alert, Checkbox, Form, Input, Space, Switch } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useRef, useState } from "react";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { OptionItem } from "@/shared/api/types/common";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { useReferenceRefresh } from "@/shared/hooks/useReferenceRefresh";
import { BusinessRegistrationForm, ConfirmButton, DataTable, ErrorBanner, HelpHint, PermissionButton, PermissionGate, StatusTag } from "@/shared/ui";

export function OptionDictionarySection({ onDraftChange, code, title, description, titleInTab = false, linkedField, renameOnly = false, allowDisable = false, allowReorder = false, allowDefault = false, allowDelete = true }: {
  onDraftChange?: (dirty: boolean) => void;
  code: string; title: string; description?: string; titleInTab?: boolean; linkedField?: { field_id: number; order_type_code: string }; renameOnly?: boolean; allowDisable?: boolean; allowReorder?: boolean; allowDefault?: boolean; allowDelete?: boolean;
}) {
  const [modified, setModified] = useState(false);
  const mark = (dirty: boolean) => { setModified(dirty); onDraftChange?.(dirty); };
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingValue, setEditingValue] = useState<string | null>(null);
  const [editorStale, setEditorStale] = useState(false);
  const [mutationError, setMutationError] = useState<NormalizedError | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [form] = Form.useForm<{ option: string; is_default?: boolean }>();
  const linkedFieldId = linkedField?.field_id;
  const linkedScope = linkedField?.order_type_code;
  const { can } = useSession();
  const permission = linkedField ? "field-definition.manage"
    : ["CUSTOMER_SOURCE", "LEAD_TYPE"].includes(code) ? "option-set.customer"
    : ["STUDIO_INCOME_ITEM", "STUDIO_EXPENSE_ITEM"].includes(code) ? "option-set.studio"
    : code === "WECHAT_FOLLOWUP_STATUS" ? "option-set.ai" : "option-set.manage";
  const writable = can(permission) && (code !== "WECHAT_FOLLOWUP_STATUS" || (can("wechat.read") && can("wechat.manage")));
  const load = useCallback(async () => {
    if (linkedFieldId !== undefined) {
      if (!linkedScope) throw new Error("关联的自定义字段不可用");
      const fields = await orderFormFieldsApi.list(linkedScope, true);
      const field = fields.find((item) => item.id === linkedFieldId);
      if (!field) throw new Error("关联的自定义字段不存在");
      return { rows: field.options ?? [], usedValues: null };
    }
    const set = await optionSetsApi.get(code);
    return { rows: set.options ?? [], usedValues: set.used_values ?? null };
  }, [code, linkedFieldId, linkedScope]);
  const { data: loaded, loading, error: loadError, reload } = useSettingsResource(load);
  const refreshFromOtherPage = useCallback(async () => {
    if (editingValue !== null) setEditorStale(true);
    await reload();
  }, [editingValue, reload]);
  useReferenceRefresh("optionSets", refreshFromOtherPage, true);
  useReferenceRefresh("formFields", refreshFromOtherPage, true);
  // 仅预览同一词典或关联字段，写操作继续等待本次读取及使用情况校验。
  const preview = loading && !loaded && !loadError
    ? linkedFieldId === undefined ? optionSetsApi.peekOptions(code)
      : linkedScope ? orderFormFieldsApi.peekList(linkedScope)?.find(field => field.id === linkedFieldId)?.options : undefined
    : undefined;
  const rows: OptionItem[] = loaded?.rows ?? preview ?? [];
  const usageRequired = code === "STUDIO_EXPENSE_ITEM" || code === "STUDIO_INCOME_ITEM" || code === "COUNTERPARTY_TYPE";
  const error = mutationError ?? loadError;
  const canEdit = writable && !loading && !saving && !error && loaded !== null;
  const reloadSection = useCallback(async () => {
    setMutationError(null);
    if (editingValue !== null) setEditorStale(true);
    await reload();
  }, [editingValue, reload]);
  const runMutation = async (mutate: () => Promise<unknown>, onSuccess?: () => void) => {
    if (!canEdit || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await mutate();
      onSuccess?.();
      setMutationError(null);
      await reload();
    } catch (err) {
      setMutationError(normalizeError(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const updateOptions = (options: OptionItem[], onSuccess?: () => void) =>
    runMutation(() => linkedFieldId !== undefined
      ? orderFormFieldsApi.update(linkedFieldId, { options, expected_options: rows })
      : optionSetsApi.update(code, { options, expected_options: rows }), onSuccess);
  const save = async ({ option, is_default }: { option: string; is_default?: boolean }) => {
    if (!canEdit || editorStale || (renameOnly && editingValue === null)) return;
    const label = option.trim(); if (!label) return;
    if (rows.some((item) => item.value !== editingValue && item.label === label)) { form.setFields([{ name: "option", errors: [`${title}不能重复`] }]); return; }
    const onSuccess = () => {
      mark(false);
      appMessage.success(editingValue ? `${title}已更新` : `${title}已新增`);
      setEditingValue(null);
      setEditorStale(false);
      setEditorOpen(false);
      form.resetFields();
    };
    if (editingValue !== null) {
      await updateOptions(rows.map((item) => item.value === editingValue ? { ...item, label } : item), onSuccess);
    } else if (linkedFieldId !== undefined) {
      await updateOptions([
        ...rows.map((item) => is_default ? { ...item, is_default: false } : item),
        { value: "", label, ...(is_default ? { is_default: true } : {}) },
      ], onSuccess);
    } else {
      await runMutation(() => is_default ? optionSetsApi.addItem(code, label, true) : optionSetsApi.addItem(code, label), onSuccess);
    }
  };
  const move = async (value: string, offset: -1 | 1) => {
    if (!canEdit) return;
    const index = rows.findIndex((item) => item.value === value);
    const next = moveAdjacent(rows, index, offset);
    if (next) await updateOptions(next);
  };
  const mobile = useH5Viewport();
  const editorRef = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile,
    editorOpen ? (editingValue === null ? "create" : `edit-${editingValue}`) : null, saving || loading, editorRef);
  const { arrange } = useListViewColumns("OPTION_DICTIONARY", !mobile);
  const canMove = !renameOnly || allowReorder;
  const canDelete = !renameOnly && allowDelete;
  const columns: ColumnsType<OptionItem> = [
    { title: "名称", dataIndex: "label", width: mobile ? 160 : undefined },
    { title: "排序", key: "sort_order", render: (_value, _row, index) => index + 1, width: 80 },
    ...(allowDefault ? [{ title: "默认", key: "default", width: 80, render: (_value: unknown, row: OptionItem) =>
      <Checkbox checked={Boolean(row.is_default)} disabled={!canEdit || row.disabled} aria-label={`${row.label}设为默认`}
        onChange={(event) => void updateOptions(rows.map((item) => ({
          ...item, is_default: item.value === row.value && event.target.checked,
        })))} /> }] : []),
    ...(allowDisable ? [{ title: "状态", key: "status", width: 100, render: (_value: unknown, row: OptionItem) =>
      <StatusTag status={row.disabled ? "DISABLED" : "ACTIVE"} label={row.disabled ? "停用" : "启用"} /> }] : []),
    { title: "操作", key: "actions", width: mobile ? undefined : actionGroupWidth([canMove && 44, canMove && 44, 44, allowDisable && 44, canDelete && 44]), render: (_value, row) => <PermissionGate permission={permission}><Space size={4}>
      {canMove && <>
        <PermissionButton permission={permission} size="small" disabled={!canEdit || rows[0]?.value === row.value} onClick={() => void move(row.value, -1)}>上移</PermissionButton>
        <PermissionButton permission={permission} size="small" disabled={!canEdit || rows[rows.length - 1]?.value === row.value} onClick={() => void move(row.value, 1)}>下移</PermissionButton>
      </>}
      <PermissionButton permission={permission} size="small" id={triggerId(`edit-${row.value}`)} disabled={!canEdit || (modified && !editorStale && editingValue !== row.value)} onClick={() => {
        const keepDraft = (modified || editorStale) && editingValue === row.value;
        setEditorOpen(true);
        setEditorStale(false);
        setEditingValue(row.value);
        if (!keepDraft) { mark(false); form.setFieldsValue({ option: row.label }); }
      }}>编辑</PermissionButton>
      {allowDisable && (row.disabled ? <PermissionButton permission={permission} size="small" disabled={!canEdit}
        onClick={() => void updateOptions(rows.map((item) => item.value === row.value
          ? { ...item, disabled: false, ...(item.is_default ? { is_default: false } : {}) } : item))}>启用</PermissionButton>
        : <ConfirmButton permission={permission} size="small" disabled={!canEdit}
          title={`停用${title}「${row.label}」`} description={`停用后不能用于新选择；原有记录保留。${row.is_default ? "该选项的默认状态也会取消。" : ""}`}
          okText="确认停用" onConfirm={() => updateOptions(rows.map((item) => item.value === row.value
            ? { ...item, disabled: true, ...(item.is_default ? { is_default: false } : {}) } : item))}>停用</ConfirmButton>)}
      {canDelete && <>
        <ConfirmButton
          permission={permission}
          size="small"
          danger
          disabled={!canEdit || (usageRequired && (loaded?.usedValues == null || loaded.usedValues.includes(row.value))) || (editorOpen && editingValue === row.value)}
          title={`删除${title}「${row.label}」？`}
          description="删除后不可恢复。"
          okText="删除"
          onConfirm={async () => {
            if (editorOpen && editingValue === row.value) return;
            await updateOptions(rows.filter((item) => item.value !== row.value), () => appMessage.success(`${title}已删除`));
          }}
        >
          删除
        </ConfirmButton>
      </>}
    </Space></PermissionGate> },
  ];
  const submitLabel = `保存${title}`;
  const heading = titleInTab ? title : `已配置${title}`;
  return <ListCard className="dictionary-section" headingLevel={titleInTab ? undefined : 3}
    title={description ? <HelpHint label={title} text={heading}>{description}</HelpHint> : titleInTab ? undefined : heading} extra={
      writable && !editorOpen && !renameOnly && <PermissionGate permission={permission}>
        <PermissionButton permission={permission} type="primary" htmlType="button" id={triggerId("create")} disabled={!canEdit}
          onClick={() => { setEditingValue(null); setEditorStale(false); form.resetFields(); setEditorOpen(true); }}>新增</PermissionButton>
      </PermissionGate>}>
    <ErrorBanner error={error} onRetry={() => void reloadSection()} />
    <DataTable<OptionItem> loadFailed={Boolean(loadError)} className="master-data-records" h5Summary={allowDisable ? ["label", "sort_order", "status"] : ["label", "sort_order"]} columns={arrange(columns.filter(column => column.key !== "actions" || writable))} rows={rows} loading={loading} retainResult={preview != null} emptyText={loadError ? `${title}数据不可用，请点击重新加载` : `暂无${title}`} pagination={false} rowKey="value" />
    {writable && <div ref={editorRef} hidden={!editorOpen}>{editorStale && <Alert type="warning" showIcon message="选项已刷新，请重新选择要编辑的选项；当前输入已保留。" />}<FieldConfigScope scope="SYSDICT" active={true}><BusinessRegistrationForm className="dictionary-editor" form={form} layout="inline" onFinish={save} onValuesChange={() => mark(true)} disabled={!canEdit}>
      <CfgItem name="option" label={title} rules={[{ required: true, whitespace: true, message: `请输入${title}` }]}><Input placeholder="请输入名称" /></CfgItem>
      {allowDefault && editingValue === null && <Form.Item name="is_default" label="默认" valuePropName="checked"><Switch checkedChildren="是" unCheckedChildren="否" /></Form.Item>}
      <Form.Item><PermissionButton permission={permission} type="primary" htmlType="submit" loading={saving} disabled={editorStale} aria-label={submitLabel} aria-busy={saving}>保存</PermissionButton></Form.Item>
      <Form.Item><PermissionButton permission={permission} disabled={saving} onClick={() => { mark(false); setEditingValue(null); setEditorStale(false); setEditorOpen(false); form.resetFields(); }}>取消</PermissionButton></Form.Item>
    </BusinessRegistrationForm></FieldConfigScope></div>}
  </ListCard>;
}
