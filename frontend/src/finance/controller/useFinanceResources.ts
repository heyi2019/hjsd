import { useCallback, useLayoutEffect, useRef } from "react";
import { useReloadOnActive } from "../../shared/state/reloadOnActive";
import { useCashflowResources } from "../cashflow/useCashflowResources";
import { useDepositResources } from "../deposits/useDepositResources";
import { usePoolResources } from "../overview/usePoolResources";
import { useReconciliationResources } from "../reconciliation/useReconciliationResources";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { OverviewDetail } from "../cashflow/useCashflowResources";
import type { PeriodState } from "../../shared/state/businessPeriod";

export function useFinanceResources(active: boolean, periodState: PeriodState, activeTab: string, initialCashflowKeyword?: string, can: (code: string) => boolean = () => true, detail?: OverviewDetail) {
  const needEmployees = [
    "order.create", "report.read", "deposit.post.studio", "deposit.update.studio", "deposit.release.studio",
    "deposit.loss.studio", "deposit.post", "deposit.update", "deposit.release", "deposit.loss",
    "studio.create", "studio.update", "finance.transfer", "order.event.post", "finance.order.event.post",
    "reconciliation.create", "reconciliation.calibrate", "reconciliation.resolve",
  ].some(code => can(code));
  const needsOptions = ["payroll.pay", "studio.read", "reconciliation.read", "finance.center"].some(code => can(code));
  const poolResources = usePoolResources(active, can("finance.overview.read"), needsOptions);
  const depositsActive = active && activeTab === "deposits";
  const reconciliationsActive = active && activeTab === "reconciliations";
  const depositResources = useDepositResources(depositsActive, detail?.kind === "deposits", detail?.kind === "deposits" ? detail.pool : undefined);
  const reconciliationResources = useReconciliationResources(reconciliationsActive, detail?.kind === "pending" ? detail.asOf : undefined);
  const { employees: allEmployees, activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions(active && needEmployees);
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const cashflowEnabled = active && activeTab === "cashflows" && periodState.ready;
  const cashflow = useCashflowResources(cashflowEnabled, periodState, initialCashflowKeyword, detail);

  // 写入期间可能切页签或更换筛选条件。完成时只刷新当前已提交渲染中的列表。
  const reloaders = useRef<Array<() => Promise<void>>>([]);
  useLayoutEffect(() => {
    reloaders.current = [
      poolResources.loadPools,
      ...(depositsActive ? [depositResources.loadDeposits] : []),
      ...(reconciliationsActive ? [reconciliationResources.loadReconciliations] : []),
      ...(cashflowEnabled ? [cashflow.fetchCashflows] : []),
    ];
  }, [poolResources.loadPools, depositsActive, depositResources.loadDeposits, reconciliationsActive,
    reconciliationResources.loadReconciliations, cashflowEnabled, cashflow.fetchCashflows]);
  const load = useCallback(async () => {
    await Promise.all(reloaders.current.map(reload => reload()));
  }, []);

  useReloadOnActive(active, poolResources.loadPools);
  useReloadOnActive(depositsActive, depositResources.loadDeposits);
  useReloadOnActive(reconciliationsActive, reconciliationResources.loadReconciliations);

  return {
    funds: poolResources,
    staff: { employees, allEmployees, employeesReady, employeeError, reloadEmployees },
    deposit: depositResources,
    reconciliation: reconciliationResources,
    cashflow,
    load,
  };
}
