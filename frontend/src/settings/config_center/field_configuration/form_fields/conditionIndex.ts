import type { OrderFormField } from "@/shared/api/types/forms";

type Option = { value: string; label: string; disabled?: boolean };
type Source = { items: readonly Option[]; labelOf?: (value: string) => string };
type ConditionInfo = { label: string; options: Option[]; labels: ReadonlyMap<string, string> };

/** 每份表单和字典快照独立建索引，只解析实际引用的依赖字段。 */
export function createConditionIndex(
  rows: OrderFormField[],
  resolve: (field: string, row?: OrderFormField) => Source,
) {
  const fields = new Map<string, OrderFormField>();
  const history = new Map<string, Set<string>>();
  const cache = new Map<string, ConditionInfo>();
  for (const row of rows) {
    if (!fields.has(row.field_key)) fields.set(row.field_key, row);
    for (const condition of [row.required_when, row.required_when?.second]) {
      if (!condition?.values?.length) continue;
      const values = history.get(condition.field) ?? new Set<string>();
      for (const value of condition.values) values.add(value);
      history.set(condition.field, values);
    }
  }

  return (field: string): ConditionInfo => {
    const cached = cache.get(field);
    if (cached) return cached;
    const row = fields.get(field);
    const { items, labelOf } = resolve(field, row);
    const options = items.filter(item => !item.disabled);
    const labels = new Map<string, string>();
    // 保留候选的原始顺序和重复项，摘要沿用首个有效名称。
    for (const { value, label } of options) {
      if (!labels.has(value)) labels.set(value, label);
    }
    const used = history.get(field);
    if (used) {
      const retired = new Map<string, string>();
      for (const { value, label, disabled } of items) {
        if (disabled && used.has(value) && !retired.has(value)) retired.set(value, label);
      }
      for (const value of used) {
        if (labels.has(value)) continue;
        const label = labelOf?.(value) ?? retired.get(value) ?? value;
        options.push({ value, label });
        labels.set(value, label);
      }
    }
    const info = { label: row?.label ?? field, options, labels };
    cache.set(field, info);
    return info;
  };
}

export type ConditionLookup = ReturnType<typeof createConditionIndex>;
