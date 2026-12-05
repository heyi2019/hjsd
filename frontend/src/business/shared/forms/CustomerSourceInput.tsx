import { ConfigProvider, Form, Input } from "antd";
import { useEffect } from "react";
import { ErrorBanner, Select } from "../../../shared/ui";
import { hasOptionBehavior, useOptionSetResource } from "../../../shared/lib/optionSets";
import { CfgItem } from "../../../shared/forms/configurable-field/items";

/** 客户来源只允许选择预设值；「其他」时再收集具体渠道，避免自由输入导致来源口径分散。 */
export function CustomerSourceFields(props: { name: string; otherName: string; onDefault?: (name: string, value: string) => void }) {
  const source = Form.useWatch(props.name);
  const form = Form.useFormInstance();
  const { componentDisabled } = ConfigProvider.useConfig();
  const sourceOptions = useOptionSetResource("CUSTOMER_SOURCE");
  useEffect(() => {
    if (form.isFieldTouched(props.name) || form.getFieldValue(props.name) != null) return;
    const defaultSource = sourceOptions.options?.find((option) => option.is_default && !option.disabled);
    if (!defaultSource) return;
    form.setFieldValue(props.name, defaultSource.value);
    props.onDefault?.(props.name, defaultSource.value);
  }, [form, props.name, props.onDefault, sourceOptions.options]);
  const isOtherSource = hasOptionBehavior(sourceOptions.options, source, "OTHER");
  const onChange = (value: string) => {
    if (!hasOptionBehavior(sourceOptions.options, value, "OTHER")) form.setFieldValue(props.otherName, undefined);
  };

  return (
    <>
      <ErrorBanner error={sourceOptions.error} onRetry={sourceOptions.retry} retrying={sourceOptions.loading} />
      <CfgItem name={props.name} label="客户来源" rules={[{ validator: (_rule, value) => value && sourceOptions.options === null ? Promise.reject(new Error("客户来源字典不可用，请重新加载")) : Promise.resolve() }]}>
        <Select placeholder="请选择客户来源" options={sourceOptions.options ?? []} loading={sourceOptions.loading} disabled={componentDisabled || sourceOptions.options === null} onChange={onChange} />
      </CfgItem>
      <CfgItem
        className="customer-source-other"
        name={props.otherName}
        label="其他来源"
        rules={isOtherSource ? [{ required: true, whitespace: true, message: "请输入其他来源" }] : []}
      >
        <Input maxLength={64} disabled={componentDisabled || !isOtherSource} placeholder={isOtherSource ? "请输入来源名称" : "选择其他后可填写"} />
      </CfgItem>
    </>
  );
}
