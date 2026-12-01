/** 统一显示服务端给出的操作人标签。 */
export function operatorDisplayName(name?: string | null): string {
  return name || "-";
}

export function indexEmployeeNames(employees: ReadonlyArray<{ id: number; display_name: string }>): Map<number, string> {
  const names = new Map<number, string>();
  for (const employee of employees) {
    const id = employee.id;
    if (!Number.isNaN(id) && !names.has(id)) names.set(id, employee.display_name);
  }
  return names;
}

/** 按记录中的顺序展示多人姓名。缺失编号的显示方式由历史记录的口径决定。 */
export function operatorNamesById(
  ids: readonly number[] | null | undefined,
  names: ReadonlyMap<number, string>,
  unknown: (id: number) => string = (id) => `#${id}`,
): string {
  return (ids ?? []).map((id) => names.get(id) ?? unknown(id)).filter(Boolean).join("、");
}
