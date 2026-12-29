import { DetailLoading } from "@/shared/ui/PageLoading";
import { PartyDuplicateNotice } from "./PartyDuplicateNotice";
import { H5PartyOption } from "@h5/shared/ui/H5PartyOption";
import { customerLabel } from "./partyLabels";
import { Form, Input } from "antd";
import { useCallback, useContext, useEffect } from "react";
import { customersApi } from "../../api/customers.api";
import { CfgItem } from "../configurable-field/items";
import { useFieldConfig } from "../configurable-field/context";
import { isFieldActive, resolveRules, useConditionValues } from "../configurable-field/rules";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { ErrorBanner, PermissionButton, Select } from "../../ui";
import { usePartyPicker } from "./usePartyPicker";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5FormCardsContext } from "../../ui/modals/BusinessRegistrationForm";

export function CustomerField({ placeholder, selectedId, selectedLabel, permission, required = false, alwaysActive = false, onInteraction, sourceFieldKey = "__customer_source" }: { placeholder?: string; selectedId?: number | null; selectedLabel?: string; permission: React.ComponentProps<typeof PermissionButton>["permission"]; required?: boolean; alwaysActive?: boolean; onInteraction?: () => void; sourceFieldKey?: string }) {
  const mobile = useH5Viewport();
  const cards = useContext(H5FormCardsContext);
  const findCustomers = useCallback((keyword: string) => cards
    ? customersApi.options(keyword, false, true) : customersApi.options(keyword), [cards]);
  const { form, creating, options, searchText, open, setOpen, selected, picker, search, select, editName, create } =
    usePartyPicker("customer", findCustomers, customerLabel, true);
  const sources = useOptionSetResource("CUSTOMER_SOURCE", creating);
  const config = useFieldConfig();
  const conditionValues = useConditionValues(config, sourceFieldKey);
  const sourceActive = isFieldActive(config, sourceFieldKey);
  useEffect(() => {
    if (!creating || !sourceActive || !sources.options || form.isFieldTouched(["customer_input", "source"]) || form.getFieldValue(["customer_input", "source"])) return;
    const selectedSource = sources.options.find((item) => item.is_default && !item.disabled);
    if (selectedSource) form.setFieldValue(["customer_input", "source"], selectedSource.value);
  }, [creating, sourceActive, sources.options, form]);
  return <>
    <Form.Item name="customer_search" hidden><Input /></Form.Item>
    <Form.Item name="customer_selected_name" hidden><Input /></Form.Item>
    <Form.Item name="customer_mode" initialValue={form.getFieldValue("customer_mode") == null ? "existing" : undefined} hidden><Input /></Form.Item>
    {creating ? <>
      <PartyDuplicateNotice kind="customer" permission={permission} onReturn={(name) => { onInteraction?.(); editName(name); }} />
      <Form.Item name={["customer_input", "display_name"]} label="客户名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写客户名称" }]}>
        <Input maxLength={128} autoFocus allowClear onChange={(event) => editName(event.target.value)} />
      </Form.Item>
      {sourceActive && <Form.Item name={["customer_input", "source"]} label="客户来源" preserve={false}
        rules={resolveRules(config, sourceFieldKey, [{ required: true, message: "请选择客户来源" }, { validator: (_rule, value) => {
          if (value && !sources.options) return Promise.reject(new Error("客户来源字典不可用，请重新加载"));
          return !value || sources.options?.some((item) => item.value === value && !item.disabled)
            ? Promise.resolve() : Promise.reject(new Error("请选择可用的客户来源"));
        } }], conditionValues)}
        extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
        <Select placeholder="请选择客户来源" loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []} />
      </Form.Item>}
    </> : <CfgItem name="customer_id" fixedLabel="客户" alwaysActive={alwaysActive} rules={required ? [{ required: true, message: "请选择客户" }] : []}>
    <Select ref={picker} showSearch allowClear filterOption={false}
      placeholder={cards ? "请选择或搜索客户" : placeholder}
      placement={mobile ? "topLeft" : undefined} listHeight={mobile ? 160 : undefined}
      loading={options.loading} open={open} onOpenChange={setOpen} searchValue={searchText}
      onSearch={(value) => { form.setFieldValue("customer_search", value); onInteraction?.(); search(value); }}
      onChange={(value) => { form.setFieldValue("customer_search", undefined); onInteraction?.(); select(value); }}
      popupRender={(menu) => <>
        {menu}
        {searchText.trim() && <div onMouseDown={(event) => event.preventDefault()}>
          <PermissionButton permission={permission} type="link" onClick={() => { form.setFieldValue("customer_search", undefined); onInteraction?.(); create(); }}>{`新建客户：${searchText.trim()}`}</PermissionButton>
        </div>}
      </>}
      notFoundContent={options.loading ? <DetailLoading compact message="正在搜索…" /> : options.error
          ? <div onMouseDown={(event) => event.preventDefault()}><ErrorBanner error={options.error} onRetry={options.retry} /></div>
          : "未找到匹配的客户"}
      options={options.rows.map((row) => ({ value: row.id, label: customerLabel(row), row }))}
      optionRender={cards ? (option) => <H5PartyOption name={option.data.row.display_name}
        number={option.data.row.customer_no} contactHint={option.data.row.contact_hint} /> : undefined}
      labelRender={({ value, label }) => label ?? (selected?.id === value ? selected.label : (value === selectedId ? selectedLabel : "") || `#${value}`)}
    />
  </CfgItem>}
  </>;
}
