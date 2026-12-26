import type { OrderFormField } from "@/shared/api/types/forms";
import { distinguishFieldLabels } from "../../shared/fieldOptionLabels";

export function buildFieldChoices(
  rows: readonly OrderFormField[],
  editingKey: string | undefined,
  sectionLabel: (key?: string) => string,
) {
  const configuredKeys = new Set<string>();
  const textKeys = new Set<string>();
  const candidates = [];
  for (const row of rows) {
    const { field_key: key, required_when: condition } = row;
    configuredKeys.add(key);
    if (row.is_custom && row.field_type === "TEXT") textKeys.add(key);
    if (!row.is_active || condition?.hide_when_unmet || condition?.readonly_when_unmet || key === editingKey) continue;
    candidates.push({
      value: key,
      fieldKey: key,
      label: row.label.trim() || key,
      context: sectionLabel(row.section),
    });
  }
  // 先统一区分重名，再筛选文本来源，确保两个选择器展示相同的字段名称。
  const dependencyOptions = distinguishFieldLabels(candidates);
  const copyOptions = dependencyOptions.filter(item => textKeys.has(item.value));
  return { configuredKeys, dependencyOptions, copyOptions };
}
