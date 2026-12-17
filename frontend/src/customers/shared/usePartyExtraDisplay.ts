import { useMemo } from "react";
import type { OrderFormField } from "@/shared/api/types/forms";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";

export function usePartyExtraDisplay(fields: OrderFormField[]) {
  return useMemo(() => {
    const definitions = new Map<string, OrderFormField>();
    const options = new Map<string, OrderFormField["options"]>();
    for (const field of fields) {
      // 沿用历史配置的重复键规则：名称与状态取末条，选项取首条。
      definitions.set(field.field_key, field);
      if (!options.has(field.field_key)) options.set(field.field_key, field.options);
    }
    return (values?: Record<string, unknown> | null) =>
      buildFormExtraDisplay(values, definitions).map(item => ({
        ...item, text: formatExtraDisplayValue(item.value, options.get(item.key)),
      }));
  }, [fields]);
}
