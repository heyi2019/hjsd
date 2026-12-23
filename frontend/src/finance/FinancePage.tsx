import { preloadLabel } from "@/shared/ui/preloadLabel";
/** 资金中心：总览 / 资金明细 / 工作室运营 / 工资发放 / 押金 / 对账。
 *  逻辑层见 useFinancePageController；视图和弹窗按所属功能分目录。 */
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/finance/H5Finance.css";
import "./FinancePage.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Tabs } from "antd";
import { Suspense, useEffect, useState } from "react";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/DataTable";
import { StudioExpensePanel } from "./studio/StudioExpensePanel";
import { useFinancePageController } from "./controller/useFinancePageController";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { OverviewTab } from "./overview/OverviewTab";
import { CashflowTab } from "./cashflow/CashflowTab";
import { DepositSection } from "./deposits/DepositSection";
import { ReconciliationTab } from "./reconciliation/ReconciliationTab";
import { preloadablePage } from "../shared/reload/moduleRecovery";
import { visibleFundsTabs } from "../app/navigation";
import { useSession } from "../shared/state/session";
import { DepositModal } from "./deposits/DepositModal";
import { LossModal, ReleaseModal } from "./deposits/DepositSettlementModals";
import { TransferModal } from "./overview/TransferModal";
import { ReconciliationModal } from "./reconciliation/modals/ReconciliationModal";
import { ResolveReconciliationModal } from "./reconciliation/modals/ResolveReconciliationModal";
const PayrollPanel = preloadablePage(() => import("./payroll/PayrollPanel").then(module => ({ default: module.PayrollPanel })));

export function FinancePage({ active = true, initialFundsTab, initialCashflowKeyword }: {
  active?: boolean;
  initialFundsTab?: "cashflows" | "deposits" | "reconciliations";
  initialCashflowKeyword?: string;
} = {}) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const periodState = useBusinessPeriod();
  const allowed = visibleFundsTabs(can);
  const [requestedTab, setActiveTab] = useState(initialFundsTab ?? "overview");
  const activeTab = allowed.includes(requestedTab) ? requestedTab : allowed[0] ?? "";
  // keep-alive 下资金页不重挂载，URL 深链参数变化须同步进本地 state（审计「处理」列二次跳转场景）。
  // 只在传值非空时覆盖：普通导航回资金页（无 tab 参数）保留用户当前所在页签。
  useEffect(() => {
    if (initialFundsTab) setActiveTab(initialFundsTab);
  }, [initialFundsTab]);
  const ctrl = useFinancePageController(active && Boolean(activeTab), periodState, activeTab, initialCashflowKeyword);
  const cashflowTab = activeTab === "cashflows" || activeTab === "studio-operations";
  const waitingForPeriod = active && !periodState.ready && !periodState.error && cashflowTab;
  if (!activeTab) return <p role="status">暂无可查看的资金页面</p>;
  return (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <section className={mobile ? "ui-stack h5-finance h5-report-layout" : "ui-stack desktop-center finance-desktop"}>
      <ErrorBanner error={ctrl.fundsError} onRetry={() => void ctrl.reloadFunds()} retrying={ctrl.fundsLoading} />
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={setActiveTab}
        destroyOnHidden
        items={[
          {
            key: "overview",
            label: "总览",
            children: <OverviewTab ctrl={ctrl} />,
          },
          {
            key: "cashflows",
            label: "资金明细",
            children: <CashflowTab ctrl={ctrl} periodState={ctrl.cashflowPeriodState} />,
          },
          { key: "studio-operations", label: "工作室运营", children: <StudioExpensePanel pools={ctrl.pools} ctrl={ctrl} periodState={periodState} /> },
          ...(can("payroll.read") ? [{ key: "payroll", label: preloadLabel("工资发放", PayrollPanel.preload), children: <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
            <PayrollPanel pools={ctrl.pools} balances={ctrl.balances} fundsReady={ctrl.fundsReady} reloadFunds={ctrl.reloadFunds} />
          </Suspense> }] : []),
          { key: "deposits", label: "押金", children: <DepositSection ctrl={ctrl} /> },
          { key: "reconciliations", label: "对账", children: <ReconciliationTab ctrl={ctrl} active={active && activeTab === "reconciliations" && !ctrl.fundsLoading} /> },
        ].filter(item => allowed.includes(item.key))}
      />
      <DepositModal ctrl={ctrl} />
      <TransferModal ctrl={ctrl} />
      <ReconciliationModal ctrl={ctrl} />
      <ResolveReconciliationModal ctrl={ctrl} />
      <ReleaseModal ctrl={ctrl} />
      <LossModal ctrl={ctrl} />
    </section>
    </DataTableLoadingProvider>
  );
}
