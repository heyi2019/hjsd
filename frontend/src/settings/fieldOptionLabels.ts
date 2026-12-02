function countLabels(labels: string[]) {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return counts;
}

/** 先用中文名称区分字段，必要时补充归属和字段键。 */
export function distinguishFieldLabels<T extends { label: string; context: string; fieldKey: string }>(fields: T[]): T[] {
  const names = countLabels(fields.map(({ label }) => label));
  const withContext = fields.map((field) => ({
    ...field,
    label: names.get(field.label) === 1 ? field.label : `${field.label}（${field.context}）`,
  }));
  const contextualNames = countLabels(withContext.map(({ label }) => label));
  return withContext.map((field) => contextualNames.get(field.label) === 1
    ? field
    : { ...field, label: `${field.label} · ${field.fieldKey}` });
}
