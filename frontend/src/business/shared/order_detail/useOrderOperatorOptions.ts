import { useMemo } from "react";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { defaultOperatorUserIds } from "./editing/editor-utils";

/** 历史操作人保留展示，默认操作人只匹配当前在职员工。 */
export function useOrderOperatorOptions(employees: EmployeeOption[] | undefined, username: string) {
  const employeeOptions = useMemo(
    () => (employees ?? []).map(({ id, display_name, is_active }) => ({
      value: id, label: display_name, disabled: !is_active,
    })),
    [employees],
  );
  const defaultOperatorIds = useMemo(
    () => defaultOperatorUserIds(employees ?? [], username) ?? [],
    [employees, username],
  );
  return { employeeOptions, defaultOperatorIds };
}
