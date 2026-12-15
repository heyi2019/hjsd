import { useScopedReference } from "../reload/useScopedReference";
import type { EmployeeOption } from "../api/types/org";
import { activeEmployeeList } from "../lib/referenceOptions";
import { useCallback, useMemo } from "react";
import { employeesApi } from "../api/org.api";
import { useReferenceList } from "./useReferenceList";

/** 员工被管理页修改后刷新已加载的名单，忽略变更前发出的旧请求。 */
export function useEmployeeOptions(autoLoad = true) {
  const { items: employees, error, settled, loading, reload } = useReferenceList("employees", employeesApi.list, autoLoad);
  const reloadFresh = useCallback(() => reload(() => employeesApi.list({ fresh: true })), [reload]);
  const activeEmployees = useMemo(() => activeEmployeeList(employees), [employees]);
  return { employees, activeEmployees, error, settled, loading, reload, reloadFresh };
}

const EMPTY_ACTIVE_EMPLOYEES: EmployeeOption[] = [];

async function loadActiveEmployees() {
  const employees = await employeesApi.list();
  if (!Array.isArray(employees)) throw new Error("员工列表数据不完整，请重新加载");
  return activeEmployeeList(employees);
}

/** 按弹窗目标读取员工，避免旧名单被用作下一张订单的默认操作人。 */
export function useScopedEmployeeOptions(scope: string | undefined) {
  return useScopedReference("employees", scope, loadActiveEmployees, EMPTY_ACTIVE_EMPLOYEES);
}
