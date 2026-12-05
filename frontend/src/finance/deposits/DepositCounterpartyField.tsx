import { Form, Input, Radio } from "antd";
import { useEffect, useRef } from "react";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Deposit } from "../../shared/api/types/finance";
import { FieldConfigStatus, useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { CustomFormField } from "../../shared/forms/configurable-field/custom-fields";
import { CfgItem } from "../../shared/forms/configurable-field/items";
import { useOptionSetResource } from "../../shared/lib/optionSets";
import { ErrorBanner, Select } from "../../shared/ui";
import { useDepositOptionSearch } from "./useDepositOptionSearch";

const findCounterparties = (keyword: string) => counterpartiesApi.options(undefined, keyword);

export function DepositCounterpartyField({ required, deposit }: { required: boolean; deposit: Deposit | null }) {
  const form = Form.useFormInstance();
  const creating = Form.useWatch("counterparty_mode", form) === "new";
  const types = useOptionSetResource("COUNTERPARTY_TYPE", creating);
  const fields = useOrderFormConfig(creating ? "COUNTERPARTY" : undefined);
  const options = useDepositOptionSearch(findCounterparties, !creating);
  const picker = useRef({ open: false, typedName: "" });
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

  return <>
    <Form.Item className="deposit-counterparty-mode" name="counterparty_mode" label="合作方登记" initialValue="existing">
      <Radio.Group onChange={({ target }) => {
        form.setFieldValue("counterparty_id", undefined);
        form.setFieldValue("counterparty_input", target.value === "new" ? { display_name: picker.current.typedName } : undefined);
        picker.current.typedName = "";
        options.search("");
      }}>
        <Radio.Button value="existing">选择已有合作方</Radio.Button>
        <Radio.Button value="new">新建合作方</Radio.Button>
      </Radio.Group>
    </Form.Item>
    {creating ? <>
      <FieldConfigStatus scope="COUNTERPARTY" ready={fields.ready} error={fields.error} retry={fields.retry} />
      <Form.Item name={["counterparty_input", "display_name"]} label="合作方名称" preserve={false}
        rules={[{ required: true, whitespace: true, message: "请填写合作方名称" }]}>
        <Input maxLength={128} />
      </Form.Item>
      <Form.Item name={["counterparty_input", "type"]} label="合作方类型" preserve={false}
        rules={[{ required: true, message: "请选择合作方类型" }]}
        extra={types.error && <ErrorBanner error={types.error} onRetry={types.retry} />}>
        <Select placeholder="请选择类型" loading={types.loading} options={types.options ?? []} />
      </Form.Item>
      {Object.values(fields.config).filter((field) => field.is_active && field.is_custom)
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((field) => <CustomFormField key={field.id} def={field} nested={{ field: "counterparty_input", extras: "extra_values" }} />)}
    </> : <CfgItem name="counterparty_id" fixedLabel="合作方" alwaysActive alwaysRequired={required}
      rules={required ? [{ required: true, message: "业务押金必须选择合作方" }] : []}
      extra={options.error && <ErrorBanner error={options.error} onRetry={options.retry} />}>
      <Select showSearch allowClear filterOption={false} placeholder="输入合作方编号或名称搜索"
        loading={options.loading}
        onOpenChange={(open) => { picker.current.open = open; }}
        onSearch={(value) => {
          const keyword = value.trim();
          if (keyword || picker.current.open) picker.current.typedName = keyword;
          options.search(keyword);
        }}
        onChange={() => { picker.current.typedName = ""; }}
        notFoundContent={options.loading ? "正在搜索…" : options.error ? "合作方搜索失败" : "未找到匹配的合作方"}
        options={options.rows.map((row) => ({ value: row.id, label: `${row.counterparty_no} · ${row.display_name}` }))}
        labelRender={({ value, label }) => label ?? (value === deposit?.counterparty_id ? deposit?.counterparty_no : null) ?? `#${value}`}
      />
    </CfgItem>}
  </>;
}
