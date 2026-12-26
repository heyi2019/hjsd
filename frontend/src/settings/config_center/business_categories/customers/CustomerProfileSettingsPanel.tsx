import { Tabs } from "antd";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import { useReferenceRefresh } from "../../../../shared/hooks/useReferenceRefresh";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { ErrorBanner } from "../../../../shared/ui";
import { OptionDictionarySection } from "@/settings/shared/OptionDictionarySection";

async function loadProfileFields() {
  const fields = await orderFormFieldsApi.list("CUSTOMER", true);
  return fields.filter((field) => field.is_custom && ["SELECT", "MULTI_SELECT"].includes(field.field_type));
}

export function CustomerProfileSettingsPanel() {
  const { data, error, reload } = useSettingsResource(loadProfileFields);
  useReferenceRefresh("formFields", reload);
  return <>
    <ErrorBanner error={error} onRetry={() => void reload()} />
    <Tabs className="dictionary-tabs" destroyOnHidden items={[
      {
        key: "customer-source",
        label: "客户来源",
        children: <OptionDictionarySection titleInTab code="CUSTOMER_SOURCE" title="客户来源分类" allowDisable allowDefault />,
      },
      {
        key: "lead-type",
        label: "需求类型",
        children: <OptionDictionarySection titleInTab code="LEAD_TYPE" title="需求类型" allowDisable allowDefault />,
      },
      ...(data ?? []).map((field) => ({
        key: String(field.id),
        label: field.is_active ? field.label : `${field.label}（已停用）`,
        children: <OptionDictionarySection titleInTab code={`field-${field.id}`} title={field.label} allowDisable allowDefault
          linkedField={{ field_id: field.id, order_type_code: "CUSTOMER" }} />,
      })),
    ]} />
  </>;
}
