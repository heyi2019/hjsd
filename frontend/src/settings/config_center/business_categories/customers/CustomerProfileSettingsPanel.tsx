import { DictionaryGroup } from "../DictionaryGroup";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import { useReferenceRefresh } from "../../../../shared/hooks/useReferenceRefresh";
import { useSettingsResource } from "../../../../shared/state/useSettingsResource";
import { ErrorBanner } from "../../../../shared/ui";


async function loadProfileFields() {
  const fields = await orderFormFieldsApi.list("CUSTOMER", true);
  return fields.filter((field) => field.is_custom && ["SELECT", "MULTI_SELECT"].includes(field.field_type));
}

export function CustomerProfileSettingsPanel() {
  const { data, error, loading, reload } = useSettingsResource(loadProfileFields);
  useReferenceRefresh("formFields", reload);
  return <>
    <ErrorBanner error={error} retrying={loading} onRetry={() => void reload()} />
    <DictionaryGroup items={[
      { code: "CUSTOMER_SOURCE", tab: "客户来源", title: "客户来源分类", allowDisable: true, allowDefault: true },
      { code: "LEAD_TYPE", title: "需求类型", allowDisable: true, allowDefault: true },
      ...(data ?? []).map(field => ({
        code: `field-${field.id}`, title: field.label, tab: field.is_active ? field.label : `${field.label}（已停用）`,
        allowDisable: true, allowDefault: true, linkedField: { field_id: field.id, order_type_code: "CUSTOMER" },
      })),
    ]} />
  </>;
}
