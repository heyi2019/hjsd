import type { EmployeeOption } from "../../../../shared/api/types/org";
import type { Pool } from "../../../../shared/api/types/finance";
import { poolsApi } from "../../../../shared/api/pools.api";
import { useEmployeeOptions } from "../../../../shared/hooks/useEmployeeOptions";
import { useReferenceList } from "../../../../shared/hooks/useReferenceList";

/** 编辑器所需员工和资金账户：按需加载、错误展示与重试。 */
export function useOrderEditorReferences() {
  const { employees, error: employeeError, reload: reloadEmployees, reloadFresh: reloadFreshEmployees } = useEmployeeOptions(false);
  const { items: pools, error: poolError, reload: reloadPools } = useReferenceList("pools", poolsApi.list, false);

  async function ensureEmployees(fresh = false): Promise<EmployeeOption[]> {
    if (employees.length) {
      if (fresh) void reloadFreshEmployees().catch(() => undefined);
      return employees;
    }
    try {
      return await (fresh ? reloadFreshEmployees() : reloadEmployees());
    } catch {
      // 加载失败允许继续编辑，保存前可重试或由后端校验。
      return [];
    }
  }

  async function ensurePools(): Promise<Pool[]> {
    if (pools.length) return pools;
    try {
      return await reloadPools();
    } catch {
      return [];
    }
  }

  return {
    employees, pools, employeeError, poolError, ensureEmployees, ensurePools,
    retryEmployees: reloadFreshEmployees,
    retryPools: () => reloadPools(() => poolsApi.list({ fresh: true })),
  };
}
