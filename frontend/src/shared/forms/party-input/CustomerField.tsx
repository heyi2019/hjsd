import { Form, Input } from "antd";
import { useEffect } from "react";
import { customersApi } from "../../api/customers.api";
import { CfgItem } from "../configurable-field/items";
import { CustomFormField } from "../configurable-field/custom-fields";
import { FieldConfigStatus, useOrderFormConfig } from "../configurable-field/context";
import { useOptionSetResource, hasOptionBehavior } from "../../lib/optionSets";
import { ErrorBanner, PermissionButton, Select } from "../../ui";
import { usePartyPicker } from "./usePartyPicker";

const findCustomers = (keyword: string) => customersApi.options(keyword);
const customerLabel = (row: Awaited<ReturnType<typeof findCustomers>>[number]) => `${row.customer_no} · ${row.display_name}`;

export function CustomerField({ selectedId, selectedLabel, permission, required = false, onInteraction }: { selectedId?: number | null; selectedLabel?: string; permission: React.ComponentProps<typeof PermissionButton>["permission"]; required?: boolean; onInteraction?: () => void }) {
  const { form, creating, options, searchText, open, setOpen, selected, picker, search, select, editName, create } =
    usePartyPicker("customer", findCustomers, customerLabel, true);
  const sources = useOptionSetResource("CUSTOMER_SOURCE", creating);
  const fields = useOrderFormConfig(creating ? "CUSTOMER" : undefined);
  const sourceValue = Form.useWatch(["customer_input", "source"], form);
  const isOtherSource = hasOptionBehavior(sources.options, sourceValue, "OTHER");
  useEffect(() => {
    if (!creating || !sources.options || form.isFieldTouched(["customer_input", "source"]) || form.getFieldValue(["customer_input", "source"])) return;
    const selectedSource = sources.options.find((item) => item.is_default && !item.disabled);
    if (selectedSource) form.setFieldValue(["customer_input", "source"], selectedSource.value);
  }, [creating, sources.options, form]);
  return <>
    <Form.Item name="customer_search" hidden><Input /></Form.Item>
    <Form.Item name="customer_selected_name" hidden><Input /></Form.Item>
    <Form.Item name="customer_mode" initialValue="existing" hidden><Input /></Form.Item>
    {creating ? <>
      <FieldConfigStatus scope="CUSTOMER" ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Form.Item name={["customer_input", "display_name"]} label="客户名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写客户名称" }]}>
        <Input maxLength={128} autoFocus allowClear onChange={(event) => editName(event.target.value)} />
      </Form.Item>
      <Form.Item name={["customer_input", "source"]} label="客户来源" preserve={false}
        rules={[{ required: true, message: "请选择客户来源" }, { validator: (_rule, value) => {
          if (!sources.options) return Promise.reject(new Error("客户来源字典不可用，请重新加载"));
          return !value || sources.options.some((item) => item.value === value && !item.disabled)
            ? Promise.resolve() : Promise.reject(new Error("请选择可用的客户来源"));
        } }]}
        extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
        <Select placeholder="请选择客户来源" loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []}
          onChange={(value) => { if (!hasOptionBehavior(sources.options, value, "OTHER")) form.setFieldValue(["customer_input", "source_other"], undefined); }} />
      </Form.Item>
      {isOtherSource && (
        <Form.Item name={["customer_input", "source_other"]} label="其他来源" preserve={false}
          rules={[{ required: true, whitespace: true, message: "请填写具体来源" }]}>
          <Input maxLength={128} placeholder="请填写具体来源" />
        </Form.Item>
      )}
      {Object.values(fields.config).filter((field) => field.is_active && field.is_custom)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((field) => <CustomFormField key={field.id} def={field} nested={{ field: "customer_input", extras: "extra_values" }} />)}
    </> : <CfgItem name="customer_id" fixedLabel="客户" alwaysActive alwaysRequired={required} rules={required ? [{ required: true, message: "请选择客户" }] : []}
    extra={options.error && <ErrorBanner error={options.error} onRetry={options.retry} />}>
    <Select ref={picker} showSearch allowClear filterOption={false}
      loading={options.loading} open={open} onOpenChange={setOpen} searchValue={searchText}
      onSearch={(value) => { form.setFieldValue("customer_search", value); onInteraction?.(); search(value); }}
      onChange={(value) => { form.setFieldValue("customer_search", undefined); onInteraction?.(); select(value); }}
      popupRender={(menu) => <>
        {menu}
        {searchText.trim() && <div onMouseDown={(event) => event.preventDefault()}>
          <PermissionButton permission={permission} type="link" onClick={() => { form.setFieldValue("customer_search", undefined); onInteraction?.(); create(); }}>{`新建客户：${searchText.trim()}`}</PermissionButton>
        </div>}
      </>}
      notFoundContent={options.loading ? "正在搜索…" : options.error ? "客户搜索失败" : "未找到匹配的客户"}
      options={options.rows.map((row) => ({ value: row.id, label: customerLabel(row) }))}
      labelRender={({ value, label }) => label ?? (selected?.id === value ? selected.label : (value === selectedId ? selectedLabel : "") || `#${value}`)}
    />
  </CfgItem>}
  </>;
}
