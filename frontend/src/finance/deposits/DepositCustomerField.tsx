import { Form, Input } from "antd";
import { useEffect } from "react";
import { customersApi } from "../../shared/api/customers.api";
import type { Deposit } from "../../shared/api/types/finance";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import { FieldConfigStatus, useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import { ErrorBanner, PermissionButton, Select } from "../../shared/ui";
import { useDepositPartyPicker } from "./useDepositPartyPicker";

const findCustomers = (keyword: string) => customersApi.options(keyword);
const customerLabel = (row: Awaited<ReturnType<typeof findCustomers>>[number]) => `${row.customer_no} · ${row.display_name}`;

export function DepositCustomerField({ deposit }: { deposit: Deposit | null }) {
  const { form, creating, options, searchText, open, setOpen, selected, picker, search, select, editName, create } =
    useDepositPartyPicker("customer", findCustomers, customerLabel, true);
  const sources = useOptionSetResource("CUSTOMER_SOURCE", creating);
  const fields = useOrderFormConfig(creating ? "CUSTOMER" : undefined);
  useEffect(() => {
    if (!creating || !sources.options || form.isFieldTouched(["customer_input", "source"]) || form.getFieldValue(["customer_input", "source"])) return;
    const selectedSource = sources.options.find((item) => item.is_default && !item.disabled);
    if (selectedSource) form.setFieldValue(["customer_input", "source"], selectedSource.value);
  }, [creating, sources.options, form]);
  return <>
    <Form.Item name="customer_mode" initialValue="existing" hidden><Input /></Form.Item>
    {creating ? <>
      <FieldConfigStatus scope="CUSTOMER" ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Form.Item name={["customer_input", "display_name"]} label="客户名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写客户名称" }]}>
        <Input maxLength={128} autoFocus allowClear onChange={(event) => editName(event.target.value)} />
      </Form.Item>
      <Form.Item name={["customer_input", "source"]} label="客户来源" preserve={false}
        rules={[{ required: true, message: "请选择客户来源" }]}
        extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
        <Select placeholder="请选择客户来源" loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []} />
      </Form.Item>
      {Object.values(fields.config).filter((field) => field.is_active && field.is_custom)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((field) => <CustomFormField key={field.id} def={field} nested={{ field: "customer_input", extras: "extra_values" }} />)}
    </> : <CfgItem name="customer_id" fixedLabel="客户" alwaysActive
    extra={options.error && <ErrorBanner error={options.error} onRetry={options.retry} />}>
    <Select ref={picker} showSearch allowClear filterOption={false} placeholder="输入客户编号或名称搜索"
      loading={options.loading} open={open} onOpenChange={setOpen} searchValue={searchText}
      onSearch={search}
      onChange={select}
      popupRender={(menu) => <>
        {menu}
        {searchText.trim() && <div onMouseDown={(event) => event.preventDefault()}>
          <PermissionButton permission="deposit.post" type="link" onClick={create}>{`新建客户：${searchText.trim()}`}</PermissionButton>
        </div>}
      </>}
      notFoundContent={options.loading ? "正在搜索…" : options.error ? "客户搜索失败" : "未找到匹配的客户"}
      options={options.rows.map((row) => ({ value: row.id, label: customerLabel(row) }))}
      labelRender={({ value, label }) => label ?? (selected?.id === value ? selected.label : (value === deposit?.customer_id ? [deposit?.customer_no, deposit?.customer_name].filter(Boolean).join(" · ") : "") || `#${value}`)}
    />
  </CfgItem>}
  </>;
}
