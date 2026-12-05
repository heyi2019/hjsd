import { Tabs } from "antd";
import { orderFormFieldsApi } from "../../shared/api/orders-api/order-form-fields";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ErrorBanner } from "../../shared/ui";
import { OptionDictionarySection } from "./OptionDictionarySection";

async function loadProfileFields() {
  const fields = await orderFormFieldsApi.list("CUSTOMER", true);
  return fields.filter((field) => field.is_custom && ["SELECT", "MULTI_SELECT"].includes(field.field_type));
}

export function CustomerProfileSettingsPanel() {
  const { data, error, reload } = useSettingsResource(loadProfileFields);
  useReferenceRefresh("formFields", reload);
  return <>
    <ErrorBanner error={error} onRetry={() => void reload()} />
    <Tabs destroyOnHidden items={[
      {
        key: "customer-source",
        label: "客户来源",
        children: <OptionDictionarySection code="CUSTOMER_SOURCE" title="客户来源主数据"
          description="维护回收、代挂使用的客户来源。" />,
      },
      {
        key: "lead-type",
        label: "需求类型",
        children: <OptionDictionarySection code="LEAD_TYPE" title="需求类型" renameOnly />,
      },
      ...(data ?? []).map((field) => ({
        key: String(field.id),
        label: field.is_active ? field.label : `${field.label}（已停用）`,
        children: <OptionDictionarySection code={`field-${field.id}`} title={field.label}
          linkedField={{ field_id: field.id, order_type_code: "CUSTOMER" }} />,
      })),
    ]} />
  </>;
}
