import { ModalLoading } from "@/shared/ui/modals/ModalLoading";
import { PageLoading } from "@/shared/ui/PageLoading";
import { PanelPreloads, useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { BalanceNavigation, type BalanceReturn } from "./overview/balanceReturn";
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
import { H5PayrollLoading } from "@h5/finance/payroll/H5PayrollLoading";
import { memo, Suspense, useEffect, useState, type ReactNode } from "react";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTable";
import { useFinanceBaseResources } from "./controller/useFinanceResources";
import { useFinancePageController } from "./controller/useFinancePageController";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { OverviewTab } from "./overview/OverviewTab";
import { preloadablePage } from "../shared/reload/moduleRecovery";
import { visibleFundsTabs } from "../app/navigation";
import { useSession } from "../shared/state/session";

const TransferModal = preloadablePage(() => import("./transfers/TransferModal").then(module => ({ default: module.TransferModal })));
const CapitalPanel = preloadablePage(() => import("./studio/CapitalPanel").then(module => ({ default: module.CapitalPanel })));
const StudioExpensePanel = preloadablePage(() => import("./studio/StudioExpensePanel").then(module => ({ default: module.StudioExpensePanel })));
const CashflowTab = preloadablePage(() => import("./cashflow/CashflowTab").then(module => ({ default: module.CashflowTab })));
const DepositSection = preloadablePage(() => import("./deposits/DepositSection").then(module => ({ default: module.DepositSection })));
const ReconciliationTab = preloadablePage(() => import("./reconciliation/ReconciliationTab").then(module => ({ default: module.ReconciliationTab })));
const DepositModal = preloadablePage(() => import("./deposits/DepositModal").then(module => ({ default: module.DepositModal })));
const LossModal = preloadablePage(() => import("./deposits/DepositSettlementModals").then(module => ({ default: module.LossModal })));
const ReleaseModal = preloadablePage(() => import("./deposits/DepositSettlementModals").then(module => ({ default: module.ReleaseModal })));
const ReconciliationModal = preloadablePage(() => import("./reconciliation/modals/ReconciliationModal").then(module => ({ default: module.ReconciliationModal })));
const ResolveReconciliationModal = preloadablePage(() => import("./reconciliation/modals/ResolveReconciliationModal").then(module => ({ default: module.ResolveReconciliationModal })));
const PayrollPanel = preloadablePage(() => import("./payroll/PayrollPanel").then(module => ({ default: module.PayrollPanel })));

const loadingTab = <PageLoading />;

const tabModules: Record<string, () => Promise<void>> = {
  cashflows: CashflowTab.preload, "studio-operations": StudioExpensePanel.preload,
  capital: CapitalPanel.preload, payroll: PayrollPanel.preload,
  deposits: DepositSection.preload, reconciliations: ReconciliationTab.preload,
};

// 仅向隐藏面板传递一次停用信号，避免其他页签每次取数都重绘所有表格。
const FinancePane = memo(function FinancePane({ children }: { active: boolean; children: ReactNode }) {
  return <>{children}</>;
}, (previous, next) => !previous.active && !next.active);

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
  const [restore, remember] = useState<BalanceReturn>();
  const [detail, setDetail] = useState<OverviewDetail>();
  const [selected, setSelected] = useState<string | undefined>(props.initialFundsTab);
  useEffect(() => {
    if (props.initialFundsTab) {
      setSelected(props.initialFundsTab);
      setDetail(props.routeDetail);
    }
  }, [props.initialFundsTab, props.initialCashflowKeyword]);
  function navigate(tab: string, target?: OverviewDetail) {
    if (tab !== "overview" && target?.kind !== "account") remember(undefined);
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
  return <BalanceNavigation.Provider value={{ restore, remember }}><FinanceContent key={current ? JSON.stringify(current) : "tabs"}
    active={active} activeTab={activeTab} requestedTab={requestedTab} allowed={allowed}
    resources={resources} initialCashflowKeyword={props.initialCashflowKeyword} detail={current} navigate={navigate} /></BalanceNavigation.Provider>;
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
  const warmPanels = allowed.filter(key => key !== activeTab && tabModules[key]).map(key => tabModules[key]);
  const ready = activeTab === "overview" ? funds.fundsReady
    : activeTab === "cashflows" ? cashflow.cashflowsReady
    : activeTab === "deposits" ? deposit.depositsReady
    : activeTab === "reconciliations" && reconciliation.reconciliationsReady;
  useIdlePreload(active && ready, warmPanels);
  function openCashflows(target?: CashflowDrilldown) {
    if (active) cashflow.prepareCashflows(target);
    navigate("cashflows", target);
  }
  const period = (funds.overview ?? (activeTab === "overview" ? funds.refreshingOverview : null))?.period;
  const account = detail?.kind === "account" && detail.asOf === period?.as_of ? funds.balances[detail.pool] : undefined;
  const detailTitle = detail?.kind === "account" ? (detail.direction === "IN" ? "账户收入流水" : detail.direction === "OUT" ? "账户支出流水" : "账户明细") : detail?.kind === "outflow" ? "本期流出流水" : detail?.kind === "inflow" ? "本期流入流水" : undefined;
  const cashflowTab = activeTab === "cashflows" || activeTab === "studio-operations";
  // 首次账户读取前和刷新期间都暂停自动核对，读取失败后仍允许独立核对。
  const checkAccounts = active && activeTab === "reconciliations";
  const waitingForPeriod = active && !periodState.ready && !periodState.error && cashflowTab;
  if (!activeTab) return <p role="status">暂无可查看的资金页面</p>;
  return (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <section className={mobile ? "ui-stack h5-finance h5-report-layout" : "ui-stack desktop-center finance-desktop"}>
      <ErrorBanner error={funds.fundsError} onRetry={() => void funds.reloadFunds()} retrying={funds.fundsLoading} />
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      {detail && activeTab === requestedTab && <div className="finance-detail-context">
        <button className="funds-detail-link" type="button" onClick={() => navigate("overview")}>返回总览</button>
        <span>{detail.kind === "account" ? `${funds.pools.find(pool => pool.id === detail.pool)?.name ?? "账户"} · 截至 ${detail.asOf}${detail.direction ? " · 含内部划转" : account ? ` · 可用余额 ${account.available} 元 · 累计校准 ${account.adjustment ?? "0.00"} 元` : ""}`
          : detail.kind === "deposits" ? (detail.pool ? (funds.pools.find(pool => pool.id === detail.pool)?.name ?? `账户 ${detail.pool}`) : "全部可见账户") + " · 押金剩余占用"
          : "start" in detail ? `${detail.start} 至 ${detail.asOf} · ${detail.kind === "inflow" ? "收入" : "支出"}（不含内部划转）` : `截至 ${detail.asOf} · 待核销记录`}</span>
        <button className="funds-detail-link" type="button" onClick={() => navigate(activeTab)}>查看全部{detail.kind === "pending" ? "对账记录" : detail.kind === "deposits" ? "押金" : "流水"}</button>
      </div>}
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={tab => tab === "cashflows" && !detail ? openCashflows() : navigate(tab)}
        items={[
          {
            key: "overview",
            label: "总览",
            children: <div aria-busy={funds.fundsLoading} ref={node => {
              if (node) node.inert = Boolean(funds.refreshingOverview);
            }}>
            <OverviewTab ctrl={funds} active={active && activeTab === "overview"}
              onDeposit={period && allowed.includes("deposits") && can("deposit.read") && can("deposit.read.studio") ? pool => navigate("deposits", { kind: "deposits", pool, asOf: period.as_of }) : undefined}
              onAccount={period && allowed.includes("cashflows") ? (pool, day, direction) => openCashflows({ kind: "account", pool, asOf: day ?? period.as_of, direction }) : undefined}
              onDay={allowed.includes("cashflows") ? (day, kind) => openCashflows({ kind, start: day, asOf: day }) : undefined}
              onInflow={period && allowed.includes("cashflows") ? () => openCashflows({ kind: "inflow", start: period.start, asOf: period.as_of }) : undefined}
              onOutflow={period && allowed.includes("cashflows") ? () => openCashflows({ kind: "outflow", start: period.start, asOf: period.as_of }) : undefined}
              onPending={period && allowed.includes("reconciliations") ? () => navigate("reconciliations", { kind: "pending", asOf: period.as_of }) : undefined} />
            </div>,
          },
          {
            key: "cashflows",
            label: preloadLabel("资金明细", CashflowTab.preload),
            children: <Suspense fallback={loadingTab}><CashflowTab periodDrilldown={detail?.kind === "inflow" || detail?.kind === "outflow"} detailTitle={detailTitle} onLeaveDetail={() => navigate("cashflows")} ctrl={cashflow} periodState={cashflow.cashflowPeriodState} /></Suspense>,
          },
          { key: "studio-operations", label: preloadLabel("工作室运营", StudioExpensePanel.preload), children: <Suspense fallback={loadingTab}><StudioExpensePanel pools={funds.pools} ctrl={studio} periodState={periodState} /></Suspense> },
          { key: "capital", label: preloadLabel("资本收支", CapitalPanel.preload), children: <Suspense fallback={loadingTab}><CapitalPanel active={active && activeTab === "capital"} periodState={periodState} refreshFunds={funds.reloadFunds} /></Suspense> },
          ...(can("payroll.read") ? [{ key: "payroll", label: preloadLabel("工资发放", PayrollPanel.preload), children: <Suspense fallback={mobile ? <H5PayrollLoading /> : loadingTab}>
            <PayrollPanel active={active && activeTab === "payroll"} pools={funds.pools} balances={funds.balances} fundsReady={funds.fundsReady} reloadFunds={funds.reloadFunds} />
          </Suspense> }] : []),
          { key: "deposits", label: preloadLabel("押金", DepositSection.preload), children: <Suspense fallback={loadingTab}><DepositSection poolId={detail?.kind === "deposits" ? detail.pool : undefined} ctrl={deposit} onLeave={detail?.kind === "deposits" ? () => navigate("deposits") : undefined} /></Suspense> },
          { key: "reconciliations", label: preloadLabel("对账", ReconciliationTab.preload), children: <Suspense fallback={loadingTab}><ReconciliationTab pendingOnly={detail?.kind === "pending"} ctrl={reconciliation} active={checkAccounts} /></Suspense> },
        ].filter(item => allowed.includes(item.key)).map(item => ({
          ...item,
          children: <FinancePane active={active && item.key === activeTab}>
            <PanelPreloads.Provider value={active && item.key === activeTab ? warmPanels : []}>
              {item.children}
            </PanelPreloads.Provider>
          </FinancePane>,
        }))}
      />
      {activeTab !== "cashflows" && <>
        {deposit.depositOpen && <ModalLoading title="押金占用" onCancel={deposit.closeDeposit}>
          <DepositModal ctrl={deposit} />
        </ModalLoading>}
        {transfer.transferOpen && <ModalLoading title="资金账户划转" onCancel={transfer.closeTransfer}>
          <TransferModal ctrl={transfer} />
        </ModalLoading>}
        {reconciliation.reconciliationOpen && <ModalLoading title="资金对账" onCancel={() => {
          reconciliation.setReconciliationOpen(false);
          reconciliation.reconciliationForm.resetFields();
        }}>
          <ReconciliationModal ctrl={reconciliation} />
        </ModalLoading>}
        {reconciliation.resolveTarget && <ModalLoading title="核销对账差异" onCancel={() => {
          reconciliation.setResolveTarget(null);
          reconciliation.resolveForm.resetFields();
        }}>
          <ResolveReconciliationModal ctrl={reconciliation} />
        </ModalLoading>}
        {deposit.returnTarget && <ModalLoading title="押金释放" onCancel={() => deposit.setReturnTarget(null)}>
          <ReleaseModal ctrl={deposit} />
        </ModalLoading>}
        {deposit.lossTarget && <ModalLoading title="登记押金损失" onCancel={() => deposit.setLossTarget(null)}>
          <LossModal ctrl={deposit} />
        </ModalLoading>}
      </>}
    </section>
    </DataTableLoadingProvider>
  );
}
