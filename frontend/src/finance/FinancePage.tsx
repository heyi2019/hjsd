import { readH5Parent } from "@h5/shared/ui/h5NavigationState";
import { FinanceRecordScope } from "./shared/financeRecordScope";
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { readCashflowDetail, writeCashflowDetail } from "./overview/overviewDetailRoute";
import type { CashflowDrilldown, OverviewDetail } from "./cashflow/useCashflowResources";
import { preloadLabel } from "@/shared/ui/preloadLabel";
/** 资金中心：总览 / 资金明细 / 工作室运营 / 资本收支 / 工资发放 / 押金 / 对账。
 *  逻辑层见 useFinancePageController；视图和弹窗按所属功能分目录。 */
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/finance/H5Finance.css";
import "./FinancePage.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Tabs } from "antd";
import { Suspense, useEffect, useState } from "react";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTable";
import { CapitalPanel } from "./studio/CapitalPanel";
import { StudioExpensePanel } from "./studio/StudioExpensePanel";
import { useFinanceBaseResources } from "./controller/useFinanceResources";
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
import { TransferModal } from "./transfers/TransferModal";
import { ReconciliationModal } from "./reconciliation/modals/ReconciliationModal";
import { ResolveReconciliationModal } from "./reconciliation/modals/ResolveReconciliationModal";
const PayrollPanel = preloadablePage(() => import("./payroll/PayrollPanel").then(module => ({ default: module.PayrollPanel })));

type FinancePageProps = {
  active?: boolean;
  initialFundsTab?: "cashflows" | "deposits" | "reconciliations";
  initialCashflowKeyword?: string;
};

export function FinancePage(props: FinancePageProps = {}) {
  return useInRouterContext() ? <RoutedFinancePage {...props} /> : <FinanceNavigation {...props} />;
}

function RoutedFinancePage(props: FinancePageProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(location.search);
  const routed = location.pathname === "/funds";
  const routeDetail = routed ? readCashflowDetail(query) : undefined;
  const tab = routed ? query.get("tab") ?? "overview" : undefined;
  const requestedId = Number(query.get("record_id"));
  const recordId = (tab === "deposits" || tab === "reconciliations") && Number.isSafeInteger(requestedId) && requestedId > 0
    ? requestedId : undefined;
  const auditParent = routed && readH5Parent(location.state)?.startsWith("/settings");
  const transferNo = tab === "cashflows" && /^TRF-[0-9A-F]{20}$/i.test(query.get("keyword") ?? "") ? query.get("keyword") : null;
  function changeRoute(tab: string, detail?: OverviewDetail) {
    if (!routed) return;
    writeCashflowDetail(query, detail);
    query.delete("keyword");
    query.delete("record_id");
    if (tab === "overview") query.delete("tab");
    else query.set("tab", tab);
    navigate({ pathname: location.pathname, search: query.toString() }, { replace: true, state: location.state });
  }
  return <FinanceRecordScope.Provider value={recordId}>
    {(recordId || auditParent && transferNo) && <div className="finance-detail-context" role="group" aria-label="审计原记录">
      <strong>{transferNo ? `划转 ${transferNo}` : `${tab === "deposits" ? "押金" : "对账"}记录 #${recordId}`}</strong>
      <button type="button" className="funds-detail-link" onClick={() => {
        if (auditParent) navigate(-1);
        else changeRoute(tab!);
      }}>{auditParent ? "返回审计记录" : "查看全部记录"}</button>
    </div>}
    <FinanceNavigation key={recordId ?? "funds"} {...props} routeTab={tab} routeDetail={routeDetail} changeRoute={changeRoute} />
  </FinanceRecordScope.Provider>;
}

function FinanceNavigation(props: FinancePageProps & {
  routeTab?: string;
  routeDetail?: OverviewDetail;
  changeRoute?: (tab: string, detail?: OverviewDetail) => void;
}) {
  const [detail, setDetail] = useState<OverviewDetail>();
  const [selected, setSelected] = useState<string | undefined>(props.initialFundsTab);
  useEffect(() => {
    if (props.initialFundsTab) {
      setSelected(props.initialFundsTab);
      setDetail(props.routeDetail);
    }
  }, [props.initialFundsTab, props.initialCashflowKeyword]);
  function navigate(tab: string, target?: OverviewDetail) {
    props.changeRoute?.(tab, target);
    setSelected(tab);
    setDetail(target);
  }
  const current = props.routeTab === undefined ? detail : props.routeDetail;
  const tab = props.routeTab ?? selected;
  const { can } = useSession();
  const allowed = visibleFundsTabs(can);
  const requestedTab = tab ?? props.initialFundsTab ?? "overview";
  const activeTab = allowed.includes(requestedTab) ? requestedTab : allowed[0] ?? "";
  const active = (props.active ?? true) && Boolean(activeTab);
  const resources = useFinanceBaseResources(active, can);
  useEffect(() => {
    // 子列表未接收的请求（例如权限变化）不得留给下一次导航。
    resources.pendingCashflows.current = null;
  });
  return <FinanceContent key={current ? JSON.stringify(current) : "tabs"}
    active={active} activeTab={activeTab} requestedTab={requestedTab} allowed={allowed}
    resources={resources} initialCashflowKeyword={props.initialCashflowKeyword} detail={current} navigate={navigate} />;
}

function FinanceContent({ active, activeTab, requestedTab, allowed, resources, initialCashflowKeyword, detail, navigate }: {
  active: boolean; activeTab: string; requestedTab: string; allowed: string[];
  resources: ReturnType<typeof useFinanceBaseResources>; initialCashflowKeyword?: string;
  detail?: OverviewDetail; navigate: (tab: string, detail?: OverviewDetail) => void;
}) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const periodState = useBusinessPeriod();
  const { funds, cashflow, studio, deposit, reconciliation, transfer } = useFinancePageController(active, periodState, activeTab, resources, detail ? undefined : initialCashflowKeyword, detail);
  function openCashflows(target?: CashflowDrilldown) {
    if (active) cashflow.prepareCashflows(target);
    navigate("cashflows", target);
  }
  const period = (funds.overview ?? (activeTab === "overview" ? funds.refreshingOverview : null))?.period;
  const account = detail?.kind === "account" && detail.asOf === period?.as_of ? funds.balances[detail.pool] : undefined;
  const detailTitle = detail?.kind === "account" ? "账户明细" : detail?.kind === "outflow" ? "本期流出流水" : detail?.kind === "inflow" ? "本期流入流水" : undefined;
  const cashflowTab = activeTab === "cashflows" || activeTab === "studio-operations";
  // 首次账户读取前和刷新期间都暂停自动核对，读取失败后仍允许独立核对。
  const checkAccounts = active && activeTab === "reconciliations" && !funds.fundsLoading && (funds.fundsReady || Boolean(funds.fundsError));
  const waitingForPeriod = active && !periodState.ready && !periodState.error && cashflowTab;
  if (!activeTab) return <p role="status">暂无可查看的资金页面</p>;
  return (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <section className={mobile ? "ui-stack h5-finance h5-report-layout" : "ui-stack desktop-center finance-desktop"}>
      <ErrorBanner error={funds.fundsError} onRetry={() => void funds.reloadFunds()} retrying={funds.fundsLoading} />
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      {detail && activeTab === requestedTab && <div className="finance-detail-context">
        <button className="funds-detail-link" type="button" onClick={() => navigate("overview")}>返回总览</button>
        <span>{detail.kind === "account" ? `${funds.pools.find(pool => pool.id === detail.pool)?.name ?? "账户"} · 截至 ${detail.asOf}${account ? ` · 可用余额 ${account.available} 元 · 累计校准 ${account.adjustment ?? "0.00"} 元` : ""}`
          : detail.kind === "deposits" ? (detail.pool ? (funds.pools.find(pool => pool.id === detail.pool)?.name ?? `账户 ${detail.pool}`) : "全部可见账户") + " · 押金剩余占用"
          : "start" in detail ? `${detail.start} 至 ${detail.asOf} · ${detail.kind === "inflow" ? "收入" : "支出"}（不含内部划转）` : `截至 ${detail.asOf} · 待核销记录`}</span>
        <button className="funds-detail-link" type="button" onClick={() => navigate(activeTab)}>查看全部{detail.kind === "pending" ? "对账记录" : detail.kind === "deposits" ? "押金" : "流水"}</button>
      </div>}
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={tab => tab === "cashflows" && !detail ? openCashflows() : navigate(tab)}
        destroyOnHidden
        items={[
          {
            key: "overview",
            label: "总览",
            children: <div aria-busy={funds.fundsLoading} ref={node => {
              if (node) node.inert = Boolean(funds.refreshingOverview);
            }}>
            <OverviewTab ctrl={funds}
              onDeposit={period && allowed.includes("deposits") && can("deposit.read") && can("deposit.read.studio") ? pool => navigate("deposits", { kind: "deposits", pool, asOf: period.as_of }) : undefined}
              onAccount={period && allowed.includes("cashflows") ? (pool, day) => openCashflows({ kind: "account", pool, asOf: day ?? period.as_of }) : undefined}
              onDay={allowed.includes("cashflows") ? (day, kind) => openCashflows({ kind, start: day, asOf: day }) : undefined}
              onInflow={period && allowed.includes("cashflows") ? () => openCashflows({ kind: "inflow", start: period.start, asOf: period.as_of }) : undefined}
              onOutflow={period && allowed.includes("cashflows") ? () => openCashflows({ kind: "outflow", start: period.start, asOf: period.as_of }) : undefined}
              onPending={period && allowed.includes("reconciliations") ? () => navigate("reconciliations", { kind: "pending", asOf: period.as_of }) : undefined} />
            </div>,
          },
          {
            key: "cashflows",
            label: "资金明细",
            children: <CashflowTab periodDrilldown={detail?.kind === "inflow" || detail?.kind === "outflow"} detailTitle={detailTitle} onLeaveDetail={() => navigate("cashflows")} ctrl={cashflow} periodState={cashflow.cashflowPeriodState} />,
          },
          { key: "studio-operations", label: "工作室运营", children: <StudioExpensePanel pools={funds.pools} ctrl={studio} periodState={periodState} /> },
          { key: "capital", label: "资本收支", children: <CapitalPanel active={active && activeTab === "capital"} periodState={periodState} refreshFunds={funds.reloadFunds} /> },
          ...(can("payroll.read") ? [{ key: "payroll", label: preloadLabel("工资发放", PayrollPanel.preload), children: <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
            <PayrollPanel pools={funds.pools} balances={funds.balances} fundsReady={funds.fundsReady} reloadFunds={funds.reloadFunds} />
          </Suspense> }] : []),
          { key: "deposits", label: "押金", children: <DepositSection poolId={detail?.kind === "deposits" ? detail.pool : undefined} ctrl={deposit} onLeave={detail?.kind === "deposits" ? () => navigate("deposits") : undefined} /> },
          { key: "reconciliations", label: "对账", children: <ReconciliationTab pendingOnly={detail?.kind === "pending"} ctrl={reconciliation} active={checkAccounts} /> },
        ].filter(item => allowed.includes(item.key))}
      />
      {activeTab !== "cashflows" && <>
        <DepositModal ctrl={deposit} />
        <TransferModal ctrl={transfer} />
        <ReconciliationModal ctrl={reconciliation} />
        <ResolveReconciliationModal ctrl={reconciliation} />
        <ReleaseModal ctrl={deposit} />
        <LossModal ctrl={deposit} />
      </>}
    </section>
    </DataTableLoadingProvider>
  );
}
