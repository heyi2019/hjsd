import { Form, Input } from "antd";
import { useEffect, useRef } from "react";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Deposit } from "../../shared/api/types/finance";
import { FieldConfigStatus, useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import { ErrorBanner, PermissionButton, Select } from "../../shared/ui";
import { useDepositPartyPicker } from "./useDepositPartyPicker";

const findCounterparties = (keyword: string) => counterpartiesApi.options(undefined, keyword);
const counterpartyLabel = (row: Awaited<ReturnType<typeof findCounterparties>>[number]) => `${row.counterparty_no} · ${row.display_name}`;

export function DepositCounterpartyField({ required, deposit }: { required: boolean; deposit: Deposit | null }) {
  const { form, creating, options, searchText, open, setOpen, selected, picker, search, select, editName, create } =
    useDepositPartyPicker("counterparty", findCounterparties, counterpartyLabel, false);
  const types = useOptionSetResource("COUNTERPARTY_TYPE", creating);
  const sources = useOptionSetResource("SUPPLIER_SOURCE", creating);
  const fields = useOrderFormConfig(creating ? "COUNTERPARTY" : undefined);
  const initialized = useRef(false);
  useEffect(() => {
    if (!creating) { initialized.current = false; return; }
    if (initialized.current || !types.options) return;
    initialized.current = true;
    const defaultType = types.options.find((item) => item.is_default && !item.disabled);
    if (defaultType && !form.isFieldTouched(["counterparty_input", "type"]) && !form.getFieldValue(["counterparty_input", "type"])) {
      form.setFieldValue(["counterparty_input", "type"], defaultType.value);
    }
  }, [creating, types.options, form]);
  useEffect(() => {
    if (!creating || !sources.options || form.isFieldTouched(["counterparty_input", "source"]) || form.getFieldValue(["counterparty_input", "source"])) return;
    const selected = sources.options.find((item) => item.is_default && !item.disabled);
    if (selected) form.setFieldValue(["counterparty_input", "source"], selected.value);
  }, [creating, sources.options, form]);

  return <>
    <Form.Item name="counterparty_mode" initialValue="existing" hidden><Input /></Form.Item>
    {creating ? <>
      <FieldConfigStatus scope="COUNTERPARTY" ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Form.Item name={["counterparty_input", "display_name"]} label="合作方名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写合作方名称" }]}>
        <Input maxLength={128} autoFocus allowClear onChange={(event) => editName(event.target.value)} />
      </Form.Item>
      <Form.Item name={["counterparty_input", "type"]} label="合作方分类" preserve={false}
        rules={[{ required: true, message: "请选择合作方分类" }]}
        extra={types.error && <ErrorBanner error={types.error} onRetry={types.retry} />}>
        <Select placeholder="请选择类型" loading={types.loading} options={types.options ?? []} />
      </Form.Item>
      <Form.Item name={["counterparty_input", "source"]} label="合作方来源" preserve={false}
        rules={[{ required: true, message: "请选择合作方来源" }]}
        extra={sources.error && <ErrorBanner error={sources.error} onRetry={sources.retry} />}>
        <Select placeholder="请选择合作方来源" loading={sources.loading} disabled={sources.options === null} options={sources.options ?? []} />
      </Form.Item>
      {Object.values(fields.config).filter((field) => field.is_active && field.is_custom)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((field) => <CustomFormField key={field.id} def={field} nested={{ field: "counterparty_input", extras: "extra_values" }} />)}
    </> : <CfgItem name="counterparty_id" fixedLabel="合作方" alwaysActive alwaysRequired={required}
      rules={required ? [{ required: true, message: "工作室运营押金必须选择合作方" }] : []}
      extra={options.error && <ErrorBanner error={options.error} onRetry={options.retry} />}>
      <Select ref={picker} showSearch allowClear filterOption={false} placeholder="输入合作方编号或名称搜索"
        loading={options.loading}
        searchValue={searchText} open={open} onOpenChange={setOpen}
        onSearch={search}
        onChange={select}
        popupRender={(menu) => <>
          {menu}
          {searchText.trim() && <div onMouseDown={(event) => event.preventDefault()}>
            <PermissionButton permission="deposit.post" type="link" onClick={create}>{`新建合作方：${searchText.trim()}`}</PermissionButton>
          </div>}
        </>}
        notFoundContent={options.loading ? "正在搜索…" : options.error ? "合作方搜索失败" : "未找到匹配的合作方"}
        options={options.rows.map((row) => ({ value: row.id, label: counterpartyLabel(row) }))}
        labelRender={({ value, label }) => label ?? (selected?.id === value ? selected.label : null) ?? (value === deposit?.counterparty_id ? deposit?.counterparty_no : null) ?? `#${value}`}
      />
    </CfgItem>}
  </>;
}
