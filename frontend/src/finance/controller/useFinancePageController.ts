import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { type useFinanceBaseResources, useFinanceResources, useFinanceStaff } from "./useFinanceResources";
import { useFinanceFormActions } from "./useFinanceFormActions";
import type { OverviewDetail } from "../cashflow/useCashflowResources";
import type { PeriodState } from "../../shared/state/businessPeriod";

/** 资金中心逻辑层总入口：组合查询与写入领域。 */
export function useFinancePageController(
  active: boolean, periodState: PeriodState, activeTab: string,
  { funds, needEmployees, pendingCashflows }: ReturnType<typeof useFinanceBaseResources>,
  initialCashflowKeyword?: string, detail?: OverviewDetail,
) {
  const write = useAsyncAction();
  const { deposit, reconciliation, cashflow, load } = useFinanceResources(
    active, periodState, activeTab, funds.loadPools, initialCashflowKeyword, detail, pendingCashflows,
  );
  const actions = useFinanceFormActions({ load, reconciliations: reconciliation.reconciliations, write });
  const { loadPools: reloadFunds, ...overview } = funds;
  const accounts = { pools: funds.pools, fundsReady: funds.fundsReady };
  const staff = useFinanceStaff(active && needEmployees && (
    activeTab === "deposits" || activeTab === "reconciliations" || actions.transfer.transferOpen
    || actions.deposit.depositOpen || Boolean(actions.settlement.returnTarget || actions.settlement.lossTarget)
    || actions.reconciliation.reconciliationOpen || Boolean(actions.reconciliation.resolveTarget)
  ));
  const form = { ...accounts, ...staff, write };
  return {
    funds: { ...overview, reloadFunds, openTransfer: actions.transfer.openTransfer },
    cashflow: { ...accounts, ...cashflow, load },
    studio: { active: active && activeTab === "studio-operations", load, fundsReady: funds.fundsReady },
    deposit: { ...form, ...deposit, ...actions.deposit, ...actions.settlement },
    reconciliation: { ...form, ...reconciliation, ...actions.reconciliation, overview: funds.overview, load },
    transfer: { ...form, ...actions.transfer, balances: funds.balances },
  };
}

export type FinancePageController = ReturnType<typeof useFinancePageController>;
