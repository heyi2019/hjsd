import { activePoolList } from "@/shared/lib/referenceOptions";
import { prepareFundsForm } from "./shared/prepareFundsForm";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { ModalLoading } from "@/shared/ui/modals/ModalLoading";
import { PageLoading } from "@/shared/ui/PageLoading";
import { PanelPreloads, useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { BalanceNavigation, type BalanceReturn } from "./overview/balanceReturn";
import { readH5Parent } from "@h5/shared/ui/h5NavigationState";
import { FinanceRecordScope } from "./shared/financeRecordScope";
import { useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { readCashflowDetail, writeCashflowDetail } from "./overview/overviewDetailRoute";
import type { CashflowDrilldown, OverviewDetail } from "./cashflow/useCashflowResources";
import { readListDefaults } from "@/shared/lib/lists/listColumns";
import { prepareStudioEntry } from "./studio/studioEntry";
import { preparePayrollEntry } from "./payroll/payrollEntry";
import { preloadLabel } from "@/shared/ui/preloadLabel";
/** 资金中心：总览 / 资金明细 / 工作室运营 / 资本收支 / 工资发放 / 押金 / 对账。
 *  逻辑层见 useFinancePageController；视图和弹窗按所属功能分目录。 */
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/finance/H5Finance.css";
import "./FinancePage.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5PayrollLoading } from "@h5/finance/payroll/H5PayrollLoading";
import { Tabs } from "antd";
import { memo, startTransition, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTableLoading";
import { useFinanceBaseResources } from "./controller/useFinanceResources";
import { useFinancePageController } from "./controller/useFinancePageController";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { OverviewTab } from "./overview/OverviewTab";
import { preloadablePage } from "../shared/reload/moduleRecovery";
import { visibleFundsTabs } from "../app/navigation";
import { useSession } from "../shared/state/session";

const TransferModal = preloadablePage(() => import("./transfers/TransferModal").then(module => ({ default: module.TransferModal })));
// 复用授权后的空闲队列，只注册样式，不挂载隐藏表单或订阅业务数据。
function TransferWarmup({ enabled }: { enabled: boolean }) {
  const [Styles, setStyles] = useState<() => null>();
  const warmTransfer = useCallback(async () => {
    if (!navigator.onLine || !canWarmModules(false)) return;
    prepareFundsForm("FUNDTRANSFER");
    await TransferModal.preload();
    const { TransferStyles } = await import("./transfers/TransferModal");
    startTransition(() => setStyles(() => TransferStyles));
  }, []);
  useIdlePreload(enabled, [warmTransfer]);
  return enabled && Styles ? <Styles /> : null;
}
const CapitalPanel = preloadablePage(() => import("./studio/CapitalPanel").then(module => ({ default: module.CapitalPanel })));
const StudioExpensePanel = preloadablePage(() => import("./studio/StudioExpensePanel").then(module => ({ default: module.StudioExpensePanel })));
const CashflowTab = preloadablePage(() => import("./cashflow/CashflowTab").then(module => ({ default: module.CashflowTab })));
const DepositSection = preloadablePage(() => import("./deposits/DepositSection").then(module => ({ default: module.DepositSection })));
const ReconciliationTab = preloadablePage(() => import("./reconciliation/ReconciliationTab").then(module => ({ default: module.ReconciliationTab })));
const DepositModal = preloadablePage(() => import("./deposits/DepositModal").then(module => ({ default: module.DepositModal })));
const LossModal = preloadablePage(() => import("./deposits/DepositSettlementModals").then(module => ({ default: module.LossModal })));
const ReleaseModal = preloadablePage(() => import("./deposits/DepositSettlementModals").then(module => ({ default: module.ReleaseModal })));
const ReconciliationModal = preloadablePage(() => import("./reconciliation/modals/ReconciliationModal").then(module => ({ default: module.ReconciliationModal })));
function warmReconciliationModal() {
  prepareFundsForm("FUNDRECON");
  return ReconciliationModal.preload();
}
const ResolveReconciliationModal = preloadablePage(() => import("./reconciliation/modals/ResolveReconciliationModal").then(module => ({ default: module.ResolveReconciliationModal })));
const PayrollPanel = preloadablePage(() => import("./payroll/PayrollPanel").then(module => ({ default: module.PayrollPanel })));

const desktopLoading = <PageLoading />;
const capitalLoading = <PageLoading message="正在加载资本收支…" />;
const mobileLoading = <>
  <div className="ui-table-loading" role="status" aria-label="正在加载资金数据">
    <div className="ui-table-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </div>
  <PageLoading />
</>;

// 只在当前端可见且已授权的页签队列中准备列配置，业务数据等待用户确认切换。
function withListDefaults(load: () => Promise<void>, ...scopes: string[]) {
  return async () => {
    await Promise.all([load(), ...scopes.map(scope => readListDefaults(scope))]);
  };
}

// 百行明细渲染时只预热其他页签的代码，列配置由实际进入的列表读取。
const panelCode: Record<string, () => Promise<void>> = {
  "studio-operations": StudioExpensePanel.preload, capital: CapitalPanel.preload,
  payroll: PayrollPanel.preload, deposits: DepositSection.preload, reconciliations: ReconciliationTab.preload,
};

const tabModules: Record<string, () => Promise<void>> = {
  cashflows: withListDefaults(CashflowTab.preload, "CASHFLOW"),
  "studio-operations": withListDefaults(StudioExpensePanel.preload, "STUDIO_COMPARISON"),
  capital: CapitalPanel.preload, payroll: PayrollPanel.preload,
  deposits: withListDefaults(DepositSection.preload, "DEPOSITS"),
  reconciliations: withListDefaults(ReconciliationTab.preload, "RECONCILIATIONS"),
};
const desktopTabModules: Record<string, () => Promise<void>> = {
  ...tabModules,
  "studio-operations": withListDefaults(StudioExpensePanel.preload, "STUDIO_CASHFLOW", "STUDIO_COMPARISON"),
  payroll: withListDefaults(PayrollPanel.preload, "PAYROLL"),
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
    query.delete("proof");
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
    <RetainedPanel active={props.active !== false}>
      <FinanceNavigation key={recordId ?? "funds"} {...props} routeKey={location.key} routeTab={tab} routeDetail={routeDetail} changeRoute={changeRoute} />
    </RetainedPanel>
  </FinanceRecordScope.Provider>;
}

function FinanceNavigation(props: FinancePageProps & {
  routeKey?: string;
  routeTab?: string;
  routeDetail?: OverviewDetail;
  changeRoute?: (tab: string, detail?: OverviewDetail) => void;
}) {
  const mobile = useH5Viewport();
  const [restore, remember] = useState<BalanceReturn>();
  const [detail, setDetail] = useState<OverviewDetail>();
  const [selected, setSelected] = useState<string | undefined>(props.initialFundsTab);
  useEffect(() => {
    if (props.initialFundsTab) {
      setSelected(props.initialFundsTab);
      setDetail(props.routeDetail);
    }
  }, [props.initialFundsTab, props.initialCashflowKeyword]);
  // 窄屏页签先响应本次确认，路由提交后立即恢复由地址驱动，返回历史记录也不重放旧选择。
  const [switchingFrom, setSwitchingFrom] = useState<string>();
  if (switchingFrom !== undefined && switchingFrom !== props.routeKey) setSwitchingFrom(undefined);
  const payrollVisited = useRef(false);
  const clearPayrollEntry = useRef<(() => void) | undefined>();
  function navigate(tab: string, target?: OverviewDetail) {
    if (tab !== "overview" && target?.kind !== "account") remember(undefined);
    props.changeRoute?.(tab, target);
    // 路由确认后即查服务端上期。再次进入由保留面板按用户已选期次刷新。
    if (active && tab === "payroll" && !payrollVisited.current && allowed.includes(tab)) {
      clearPayrollEntry.current = preparePayrollEntry();
    }
    const retain = () => {
      setSelected(tab);
      setDetail(target);
    };
    // 下钻、审计定位和桌面页签等待路由提交，保留中心切出时的当前页签和详情。
    if (mobile && !target && !props.routeDetail && !props.initialCashflowKeyword) {
      setSwitchingFrom(props.routeKey);
    }
    if (mobile || props.routeTab === undefined) retain();
    else startTransition(retain);
  }
  const local = props.routeTab === undefined || (switchingFrom !== undefined && switchingFrom === props.routeKey);
  const current = local ? detail : props.routeDetail;
  const tab = local ? selected : props.routeTab;
  const { can } = useSession();
  const allowed = visibleFundsTabs(can);
  const requestedTab = tab ?? props.initialFundsTab ?? "overview";
  const activeTab = allowed.includes(requestedTab) ? requestedTab : allowed[0] ?? "";
  const active = (props.active ?? true) && Boolean(activeTab);
  const payrollActive = active && activeTab === "payroll";
  useEffect(() => {
    if (!payrollActive) return;
    payrollVisited.current = true;
    return () => {
      clearPayrollEntry.current?.();
      clearPayrollEntry.current = undefined;
    };
  }, [payrollActive]);
  const resources = useFinanceBaseResources(active, can);
  useEffect(() => {
    // 子列表未接收的请求（例如权限变化）不得留给下一次导航。
    resources.pendingCashflows.current?.cancel();
    resources.pendingCashflows.current = null;
  });
  return <BalanceNavigation.Provider value={{ restore, remember }}><FinanceContent key={current ? JSON.stringify(current) : "tabs"}
    mobile={mobile} active={active} activeTab={activeTab} requestedTab={requestedTab} allowed={allowed}
    resources={resources} initialCashflowKeyword={props.initialCashflowKeyword} detail={current} navigate={navigate} /></BalanceNavigation.Provider>;
}

function FinanceContent({ mobile, active, activeTab, requestedTab, allowed, resources, initialCashflowKeyword, detail, navigate }: {
  mobile: boolean; active: boolean; activeTab: string; requestedTab: string; allowed: string[];
  resources: ReturnType<typeof useFinanceBaseResources>; initialCashflowKeyword?: string;
  detail?: OverviewDetail; navigate: (tab: string, detail?: OverviewDetail) => void;
}) {
  const { can } = useSession();
  const periodState = useBusinessPeriod();
  const studioVisited = useRef(false);
  useEffect(() => {
    if (active && activeTab === "studio-operations") studioVisited.current = true;
  }, [active, activeTab]);
  const { funds, cashflow, studio, deposit, reconciliation, transfer } = useFinancePageController(active, periodState, activeTab, resources, detail ? undefined : initialCashflowKeyword, detail);
  const loadingTab = mobile ? mobileLoading : desktopLoading;
  const modules = activeTab === "cashflows" ? panelCode : mobile ? tabModules : desktopTabModules;
  const warmPanels = allowed.filter(key => key !== activeTab && modules[key]).map(key => modules[key]);
  // 列表就绪后只预热弹窗和表单配置，余额预览仍在点击后请求。
  if (activeTab === "reconciliations" && (can("reconciliation.create") || can("reconciliation.calibrate"))) {
    warmPanels.unshift(warmReconciliationModal);
  }
  const ready = activeTab === "overview" ? funds.fundsReady
    : activeTab === "cashflows" ? cashflow.cashflowsReady
    : activeTab === "deposits" ? deposit.depositsReady
    : activeTab === "reconciliations" && reconciliation.reconciliationsReady;
  const prepareFlowColumns = active && activeTab === "overview" && funds.fundsReady && allowed.includes("cashflows");
  useEffect(() => {
    if (prepareFlowColumns) void readListDefaults("CASHFLOW");
  }, [prepareFlowColumns]);
  // 只预读可操作的划转表单。员工和实时余额仍沿用点击时的读取与校验。
  const warmTransfer = active && activeTab === "overview" && funds.fundsReady && !funds.fundsLoading
    && !funds.fundsError && can("finance.transfer") && activePoolList(funds.pools).length >= 2;
  // 总览刚可操作时，先给用户点开的占用明细留出连接。
  const [overviewIdle, setOverviewIdle] = useState(false);
  useEffect(() => {
    if (!active || !ready || activeTab !== "overview") {
      setOverviewIdle(false);
      return;
    }
    let timer: number;
    function cleanup() {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", defer, true);
      window.removeEventListener("keydown", defer, true);
    }
    function defer() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        cleanup();
        setOverviewIdle(true);
      }, 1200);
    }
    window.addEventListener("pointerdown", defer, true);
    window.addEventListener("keydown", defer, true);
    defer();
    return cleanup;
  }, [active, ready, activeTab]);
  useIdlePreload(active && ready && (activeTab !== "overview" || overviewIdle), warmPanels);
  function openCashflows(target?: CashflowDrilldown) {
    if (active) cashflow.prepareCashflows(target);
    navigate("cashflows", target);
  }
  const period = (funds.overview ?? (activeTab === "overview" ? funds.refreshingOverview : null))?.period;
  const account = detail?.kind === "account" && detail.asOf === period?.as_of ? funds.balances[detail.pool] : undefined;
  const detailTitle = detail?.kind === "account" ? (detail.direction === "IN" ? "账户收入流水" : detail.direction === "OUT" ? "账户支出流水" : "账户明细") : detail?.kind === "outflow" ? "本期流出流水" : detail?.kind === "inflow" ? "本期流入流水" : undefined;
  const cashflowTab = activeTab === "cashflows" || activeTab === "studio-operations";
  useEffect(() => {
    // 普通流水页与列表并行加载日期控件，固定日期的下钻页面不需要它。
    if (active && activeTab === "cashflows" && !detail) {
      void import("@/shared/ui/BusinessPeriodPicker").catch(() => undefined);
    }
  }, [active, activeTab, detail]);
  // 首次账户读取前和刷新期间都暂停自动核对，读取失败后仍允许独立核对。
  const checkAccounts = active && activeTab === "reconciliations";
  const waitingForPeriod = active && !periodState.ready && !periodState.error && cashflowTab;
  if (!activeTab) return <p role="status">暂无可查看的资金页面</p>;
  return (
    <DataTableLoadingProvider preparing={waitingForPeriod}>
    <TransferWarmup enabled={warmTransfer} />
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
        onChange={tab => {
          if (tab === "cashflows" && !detail) return openCashflows();
          navigate(tab);
          if (tab === "studio-operations" && !mobile && active && periodState.ready
            && !studioVisited.current && allowed.includes(tab)) void prepareStudioEntry().catch(() => undefined);
        }}
        items={[
          {
            key: "overview",
            label: "总览",
            children: <div aria-busy={funds.fundsLoading} ref={node => {
              if (node) node.inert = Boolean(funds.refreshingOverview);
            }}>
            <OverviewTab ctrl={funds} active={active && activeTab === "overview"}
              onDeposit={period && allowed.includes("deposits") && can("deposit.read") && can("deposit.read.studio") ? pool => navigate("deposits", { kind: "deposits", pool, asOf: period.as_of }) : undefined}
              prepareAccount={() => {
                if (!document.hidden && navigator.onLine && canWarmModules(false)) void CashflowTab.preload();
              }}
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
            children: <Suspense fallback={loadingTab}><CashflowTab active={active && activeTab === "cashflows"} periodDrilldown={detail?.kind === "inflow" || detail?.kind === "outflow"} detailTitle={detailTitle} onLeaveDetail={() => navigate("cashflows")} ctrl={cashflow} periodState={cashflow.cashflowPeriodState} /></Suspense>,
          },
          { key: "studio-operations", label: preloadLabel("工作室运营", StudioExpensePanel.preload), children: <Suspense fallback={loadingTab}><StudioExpensePanel pools={funds.pools} ctrl={studio} periodState={periodState} /></Suspense> },
          { key: "capital", label: preloadLabel("资本收支", CapitalPanel.preload), children: <Suspense fallback={mobile ? loadingTab : capitalLoading}><CapitalPanel active={active && activeTab === "capital"} periodState={periodState} refreshFunds={funds.reloadFunds} /></Suspense> },
          ...(can("payroll.read") ? [{ key: "payroll", label: preloadLabel("工资发放", PayrollPanel.preload), children: <Suspense fallback={mobile ? <H5PayrollLoading /> : loadingTab}>
            <PayrollPanel active={active && activeTab === "payroll"} pools={funds.pools} balances={funds.balances} fundsReady={funds.fundsReady} reloadFunds={funds.reloadFunds} />
          </Suspense> }] : []),
          { key: "deposits", label: preloadLabel("押金", DepositSection.preload), children: <Suspense fallback={loadingTab}><DepositSection active={active && activeTab === "deposits"} poolId={detail?.kind === "deposits" ? detail.pool : undefined} ctrl={deposit} onLeave={detail?.kind === "deposits" ? () => navigate("deposits") : undefined} /></Suspense> },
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
