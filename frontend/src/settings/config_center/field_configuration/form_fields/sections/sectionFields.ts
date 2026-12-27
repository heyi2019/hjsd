import type { OrderFormField } from "@/shared/api/types/forms";

type SectionFields = { count: number; layoutFields: OrderFormField[] };

export function groupSectionFields(rows: readonly OrderFormField[]) {
  const groups = new Map<string, SectionFields>();
  for (const row of rows) {
    const key = row.section ?? "EXTRA";
    let group = groups.get(key);
    if (!group) {
      group = { count: 0, layoutFields: [] };
      groups.set(key, group);
    }
    // 管理页统计全部字段，分端调序只允许启用中的自定义字段。
    group.count++;
    if (row.is_custom && row.is_active) group.layoutFields.push(row);
  }
  return groups;
}

export function orderLayoutFields(fields: readonly OrderFormField[], order?: readonly number[]) {
  const ranks = new Map(order?.map((id, index) => [id, index]));
  const fallback = order?.length ?? 0;
  return [...fields].sort((a, b) =>
    (ranks.get(a.id) ?? fallback) - (ranks.get(b.id) ?? fallback) || a.sort_order - b.sort_order);
}
