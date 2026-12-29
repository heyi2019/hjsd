import { useCallback, useLayoutEffect, useRef } from "react";
import { useReloadOnActive } from "../../shared/state/reloadOnActive";
import { useCashflowResources } from "../cashflow/useCashflowResources";
import { useDepositResources } from "../deposits/useDepositResources";
import { usePoolResources } from "../overview/usePoolResources";
import { useReconciliationResources } from "../reconciliation/useReconciliationResources";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { OverviewDetail, PendingCashflows } from "../cashflow/useCashflowResources";
import type { PeriodState } from "../../shared/state/businessPeriod";

/** 账户跟随资金中心的激活周期，明细筛选切换不应重载这些资料。 */
export function useFinanceBaseResources(active: boolean, can: (code: string) => boolean) {
  const needEmployees = [
    "order.create", "report.read", "deposit.post.studio", "deposit.update.studio", "deposit.release.studio",
    "deposit.loss.studio", "deposit.post", "deposit.update", "deposit.release", "deposit.loss",
    "studio.create", "studio.update", "finance.transfer", "order.event.post", "finance.order.event.post",
    "reconciliation.create", "reconciliation.calibrate", "reconciliation.resolve",
  ].some(code => can(code));
  const needsOptions = ["payroll.pay", "studio.read", "reconciliation.read", "finance.center"].some(code => can(code));
  const poolResources = usePoolResources(active, can("finance.overview.read"), needsOptions);
  useReloadOnActive(active, poolResources.loadPools);
  const pendingCashflows: PendingCashflows = useRef(null);
  return {
    pendingCashflows,
    funds: poolResources,
    needEmployees,
  };
}

/** 总览只展示账户，押金、对账和划转才消费员工目录。 */
export function useFinanceStaff(enabled: boolean) {
  const { employees: allEmployees, activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(enabled);
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  return { employees, allEmployees, employeesReady, employeeError, reloadEmployees };
}

export function useFinanceResources(
  active: boolean, periodState: PeriodState, activeTab: string, loadPools: () => Promise<void>,
  initialCashflowKeyword?: string, detail?: OverviewDetail, pending?: PendingCashflows,
) {
  const depositsActive = active && activeTab === "deposits";
  const reconciliationsActive = active && activeTab === "reconciliations";
  const depositResources = useDepositResources(depositsActive, detail?.kind === "deposits", detail?.kind === "deposits" ? detail.pool : undefined);
  const reconciliationResources = useReconciliationResources(reconciliationsActive, detail?.kind === "pending" ? detail.asOf : undefined);
  const cashflowEnabled = active && activeTab === "cashflows" && periodState.ready;
  const cashflow = useCashflowResources(cashflowEnabled, periodState, initialCashflowKeyword, detail, pending);

  // 写入期间可能切页签或更换筛选条件。完成时只刷新当前已提交渲染中的列表。
  const reloaders = useRef<Array<() => Promise<void>>>([]);
  useLayoutEffect(() => {
    reloaders.current = [
      loadPools,
      ...(depositsActive ? [depositResources.loadDeposits] : []),
      ...(reconciliationsActive ? [reconciliationResources.loadReconciliations] : []),
      ...(cashflowEnabled ? [cashflow.fetchCashflows] : []),
    ];
  }, [loadPools, depositsActive, depositResources.loadDeposits, reconciliationsActive,
    reconciliationResources.loadReconciliations, cashflowEnabled, cashflow.fetchCashflows]);
  const load = useCallback(async () => {
    await Promise.all(reloaders.current.map(reload => reload()));
  }, []);

  useReloadOnActive(depositsActive, depositResources.refreshDeposits);
  useReloadOnActive(reconciliationsActive, reconciliationResources.refreshReconciliations);

  return {
    deposit: depositResources,
    reconciliation: reconciliationResources,
    cashflow,
    load,
  };
}
