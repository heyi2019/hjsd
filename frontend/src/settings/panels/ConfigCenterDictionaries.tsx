import { Form, Input, Space, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { optionSetsApi } from "../../shared/api/options.api";
import type { CustomDictionary } from "../../shared/api/types/common";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSession } from "../../shared/state/session";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { BusinessActionModal, BusinessRegistrationForm, ConfirmButton, InlineError, Select } from "../../shared/ui";
import { OptionDictionarySection } from "../options/IntermediaryPlatformSettingsPanel";
import "./ConfigCenterDictionaries.css";

export function useConfigDictionaries() {
  const { can } = useSession();
  const [createdSets, setCreatedSets] = useState<CustomDictionary[]>([]);
  const [deletedIds, setDeletedIds] = useState<number[]>([]);
  const load = useCallback(() => optionSetsApi.listCustom(), []);
  const { data: catalog, loading, error, reload } = useSettingsResource(load);
  useReferenceRefresh("optionSets", reload, true);
  useReferenceRefresh("formFields", reload);
  useEffect(() => {
    if (catalog) {
      setCreatedSets((items) => items.filter((item) => !catalog.items.some((loaded) => loaded.field_id === item.field_id)));
      setDeletedIds([]);
    }
  }, [catalog]);
  const items = [...(catalog?.items ?? []), ...createdSets.filter((item) => !catalog?.items.some((loaded) => loaded.field_id === item.field_id))]
    .filter((item) => !deletedIds.includes(item.field_id));
  return {
    items, loading, error, reload, setCreatedSets, setDeletedIds,
    canManage: can("option-set.manage") && can("field-definition.manage"),
    availableFields: (catalog?.available_fields ?? []).filter((field) => !items.some((item) => item.field_id === field.field_id)),
  };
}

type Dictionaries = ReturnType<typeof useConfigDictionaries>;

export function AddDictionary({ dictionaries, onCreated }: { dictionaries: Dictionaries; onCreated: (key: string) => void }) {
  const { loading, error, availableFields } = dictionaries;
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<{ label: string; field_id: number }>();
  const action = useAsyncAction();
  const session = useRequestSession(open);
  if (!dictionaries.canManage) return null;

  const create = ({ label, field_id }: { label: string; field_id: number }) => action.run(async () => {
    const token = session.start();
    const created = await optionSetsApi.createCustom(label.trim(), field_id);
    if (!session.isCurrent(token)) return;
    dictionaries.setCreatedSets((items) => [...items, created]);
    form.resetFields();
    setOpen(false);
    onCreated(`custom-${created.field_id}`);
    await dictionaries.reload();
  });
  return <>
    <button type="button" className="config-center__item" disabled={loading || Boolean(error) || availableFields.length === 0} onClick={() => { action.clearError(); setOpen(true); }}>
      新增字典
    </button>
    {!loading && !error && availableFields.length === 0 && <Typography.Text type="secondary">请先添加自定义单选或多选字段</Typography.Text>}
    <BusinessActionModal title="新增字典" size="compact" fieldCount={2} wrapClassName="config-center-dictionary-modal" open={open} confirmLoading={action.pending}
      cancelButtonProps={{ disabled: action.pending }} closable={!action.pending} maskClosable={!action.pending}
      onCancel={() => { if (!action.isPending()) setOpen(false); }} onOk={() => void form.submit()} okText="创建">
      <InlineError error={action.error} />
      {open && <BusinessRegistrationForm form={form} layout="vertical" onFinish={create} disabled={action.pending}>
        <Form.Item name="label" label="字典名称" rules={[{ required: true, whitespace: true, message: "请输入字典名称" }]}>
          <Input maxLength={128} placeholder="请输入字典名称" />
        </Form.Item>
        <Form.Item name="field_id" label="关联扩展字段" rules={[{ required: true, message: "请选择关联的扩展字段" }]}>
          <Select showSearch optionFilterProp="label" placeholder="请选择自定义单选或多选字段" options={availableFields.map((field) => ({
            value: field.field_id,
            label: `${field.scope_label} · ${field.field_label}${field.is_active ? "" : "（已停用）"}`,
          }))} />
        </Form.Item>
      </BusinessRegistrationForm>}
    </BusinessActionModal>
  </>;
}

export function CustomDictionaryPanel({ dictionary, dictionaries, onDeleted }: {
  dictionary: CustomDictionary;
  dictionaries: Dictionaries;
  onDeleted: () => void;
}) {
  const session = useRequestSession(dictionary.field_id);
  const remove = async () => {
    const token = session.start();
    await optionSetsApi.deleteCustom(dictionary.field_id);
    dictionaries.setCreatedSets((items) => items.filter((item) => item.field_id !== dictionary.field_id));
    dictionaries.setDeletedIds((ids) => [...ids, dictionary.field_id]);
    if (session.isCurrent(token)) onDeleted();
    await dictionaries.reload();
  };
  return <>
    <Space wrap>
      <Typography.Text type="secondary">关联字段：{dictionary.scope_label} · {dictionary.field_label}</Typography.Text>
      {dictionaries.canManage && <ConfirmButton key={dictionary.field_id} permission="option-set.manage" danger
        title={`删除字典「${dictionary.label}」？`} description="删除后，关联的扩展字段及其选项仍会保留。" okText="删除" onConfirm={remove}>
        删除字典
      </ConfirmButton>}
    </Space>
    <OptionDictionarySection key={dictionary.field_id} code={`field-${dictionary.field_id}`} title={dictionary.label} description="维护关联扩展字段的选项。" linkedField={dictionary} />
  </>;
}
