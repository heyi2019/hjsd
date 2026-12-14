import { useCallback, useRef } from "react";
import { useReloadOnActive } from "../../shared/state/reloadOnActive";
import { useCashflowResources } from "../cashflow/useCashflowResources";
import { useDepositResources } from "../deposits/useDepositResources";
import { usePoolResources } from "../overview/usePoolResources";
import { useReconciliationResources } from "../reconciliation/useReconciliationResources";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { PeriodState } from "../../shared/state/businessPeriod";

/** 资金中心数据/查询层：资金账户、余额、押金、流水、对账的加载与筛选，以及派生统计。
 *  逐字切片自原 useFinancePageController，仅按职责归位；写操作见 useFinanceFormActions。 */
export function useFinanceResources(active: boolean, periodState: PeriodState, cashflowsActive: boolean, initialCashflowKeyword?: string) {
  const poolResources = usePoolResources(active);
  const depositResources = useDepositResources(active);
  const reconciliationResources = useReconciliationResources(active);
  const { employees: allEmployees, activeEmployees: employees, error: employeeError, settled: employeesSettled, loading: employeesLoading, reloadFresh: reloadEmployees } = useEmployeeOptions();
  const employeesReady = employeesSettled && !employeesLoading && !employeeError;
  const cashflowEnabled = cashflowsActive && periodState.ready;
  const cashflowEnabledRef = useRef(cashflowEnabled);
  cashflowEnabledRef.current = cashflowEnabled;
  const cashflow = useCashflowResources(cashflowEnabled, periodState, initialCashflowKeyword);

  const load = useCallback(async (includeCashflow = true) => {
    await Promise.all([
      poolResources.loadPools(),
      depositResources.loadDeposits(),
      reconciliationResources.loadReconciliations(),
      ...(includeCashflow && cashflowEnabledRef.current ? [cashflow.fetchCashflows()] : []),
    ]);
  }, [cashflow.fetchCashflows, depositResources.loadDeposits, poolResources.loadPools, reconciliationResources.loadReconciliations]);

  // keep-alive：建单（initial_buy/initial_costs）与退款都会生成资金流水，重新激活时重拉避免资金中心过期。
  useReloadOnActive(active, () => load(false));

  // 四张统计卡全部取服务端汇总（Decimal 聚合）：前端不再对卡片浮点累加，也不再有 N+1。
  const unavailableAmount = poolResources.fundsError ? "不可用" : "—";
  const balanceTotals = poolResources.overview;
  const totalAvailable = poolResources.fundsReady && balanceTotals ? balanceTotals.available : unavailableAmount;
  const totalDeposit = poolResources.fundsReady && balanceTotals ? balanceTotals.deposit_held : unavailableAmount;

  return {
    pools: poolResources.pools,
    employees,
    allEmployees,
    employeesReady,
    employeeError,
    reloadEmployees,
    balances: poolResources.balances,
    overview: poolResources.fundsReady ? poolResources.overview : null,
    deposits: depositResources.deposits,
    depositTotals: depositResources.depositTotals,
    depositsPaging: depositResources.depositsPaging,
    setDepositsPage: depositResources.setDepositsPage,
    depositsReady: depositResources.depositsReady,
    depositsLoading: depositResources.depositsLoading,
    depositsError: depositResources.depositsError,
    reloadDeposits: depositResources.loadDeposits,
    ...cashflow,
    reconciliations: reconciliationResources.reconciliations,
    reconciliationsPaging: reconciliationResources.reconciliationsPaging,
    setReconciliationsPage: reconciliationResources.setReconciliationsPage,
    reconciliationsReady: reconciliationResources.reconciliationsReady,
    reconciliationsLoading: reconciliationResources.reconciliationsLoading,
    reconciliationsError: reconciliationResources.reconciliationsError,
    reloadReconciliations: reconciliationResources.loadReconciliations,
    fundsReady: poolResources.fundsReady,
    fundsLoading: poolResources.fundsLoading,
    fundsError: poolResources.fundsError,
    reloadFunds: poolResources.loadPools,
    load,
    totalAvailable,
    totalDeposit,
  };
}
