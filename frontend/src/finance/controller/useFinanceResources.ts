import { useCallback, useRef } from "react";
import { useReloadOnActive } from "../../shared/state/reloadOnActive";
import { useCashflowResources } from "../cashflow/useCashflowResources";
import { useDepositResources } from "../deposits/useDepositResources";
import { usePoolResources } from "../overview/usePoolResources";
import { useReconciliationResources } from "../reconciliation/useReconciliationResources";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import type { OverviewDetail } from "../cashflow/useCashflowResources";
import type { PeriodState } from "../../shared/state/businessPeriod";

/** 资金中心数据/查询层：资金账户、余额、押金、流水、对账的加载与筛选，以及派生统计。
 *  逐字切片自原 useFinancePageController，仅按职责归位；写操作见 useFinanceFormActions。 */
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
  const visibleResources = useRef({ depositsActive, reconciliationsActive, cashflowEnabled });
  visibleResources.current = { depositsActive, reconciliationsActive, cashflowEnabled };
  const cashflow = useCashflowResources(cashflowEnabled, periodState, initialCashflowKeyword, detail);

  const load = useCallback(async (includeCashflow = true) => {
    const visible = visibleResources.current;
    await Promise.all([
      poolResources.loadPools(),
      ...(visible.depositsActive ? [depositResources.loadDeposits()] : []),
      ...(visible.reconciliationsActive ? [reconciliationResources.loadReconciliations()] : []),
      ...(includeCashflow && visible.cashflowEnabled ? [cashflow.fetchCashflows()] : []),
    ]);
  }, [cashflow.fetchCashflows, depositResources.loadDeposits, poolResources.loadPools, reconciliationResources.loadReconciliations]);

  // keep-alive：建单（initial_buy/initial_costs）与退款都会生成资金流水，重新激活时重拉避免资金中心过期。
  useReloadOnActive(active, poolResources.loadPools);
  useReloadOnActive(depositsActive, depositResources.loadDeposits);
  useReloadOnActive(reconciliationsActive, reconciliationResources.loadReconciliations);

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
    // 仅供总览刷新时展示，明细与写操作仍以 fundsReady 为准。
    refreshingOverview: poolResources.fundsLoading && can("finance.overview.read") ? balanceTotals : null,
    overview: poolResources.fundsReady ? poolResources.overview : null,
    deposits: depositResources.deposits,
    outstanding: depositResources.outstanding, setOutstanding: depositResources.setOutstanding,
    sort: depositResources.sort, setSort: depositResources.setSort, due: depositResources.due, setDue: depositResources.setDue,
    depositTotals: depositResources.depositTotals,
    depositsPaging: depositResources.depositsPaging,
    setDepositsPage: depositResources.setDepositsPage,
    depositsReady: depositResources.depositsReady,
    depositsLoading: depositResources.depositsLoading,
    depositsError: depositResources.depositsError,
    reloadDeposits: depositResources.loadDeposits,
    ...cashflow,
    reconciliations: reconciliationResources.reconciliations,
    checkAccount: reconciliationResources.checkAccount, setCheckAccount: reconciliationResources.setCheckAccount,
    checkState: reconciliationResources.checkState, setCheckState: reconciliationResources.setCheckState,
    checkTotals: reconciliationResources.checkTotals,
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
