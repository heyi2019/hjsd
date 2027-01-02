import { dailyTrendRange } from "./reports/daily/dailyTrendRange";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { cachedListDefaults } from "@/shared/lib/lists/listColumns";
import { reportsApi } from "@/shared/api/reports.api";
import { DetailLoading, PageLoading } from "@/shared/ui/PageLoading";
import { PanelPreloads } from "../shared/hooks/useIdlePreload";
import { RetainedPanel } from "../shared/ui/RetainedPanel";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { preloadLabel } from "@/shared/ui/preloadLabel";
import { useSession } from "@/shared/state/session";
/** 经营中心：经营损益 / 分润对账 / 数据中心（RPT-01）。
 * 各报表视图拆到 ./reports/*.tsx（导出按钮在各自页内），本文件只留 Tab 壳。
 * 统计周期与工作台共享。 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/operations/reports/H5Reports.css";
import "./ReportsPage.css";
import "@h5/operations/reports/H5ReportNavigation.css";
import { Tabs } from "antd";
import dayjs from "dayjs";
import { Suspense, useCallback, useEffect, useState } from "react";
import { DataCenterPanel } from "./reports/DataCenterPanel";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTableLoading";
import { type ReportRange, ReportsActiveContext } from "./reports/shared";
import { preloadablePage } from "../shared/reload/moduleRecovery";
import { AnalysisReport, ReportCommission as Commission } from "./reportEntry";

const PayrollExpenses = preloadablePage(() => import("./reports/profit/PayrollExpensesReport"));
const Investment = preloadablePage(() => import("./reports/profit/InvestmentReport"));
const OrderProfit = preloadablePage(() => import("./reports/profit/OrderProfitReport").then(module => ({ default: module.OrderProfit })));
const OperatingPnl = preloadablePage(() => import("./reports/profit/OperatingPnlReport").then(module => ({ default: module.OperatingPnl })));
const BusinessPnl = preloadablePage(() => import("./reports/profit/BusinessPnlReport").then(module => ({ default: module.BusinessPnl })));
const DailyCenter = preloadablePage(() => import("./reports/daily/DailyCenter").then(module => ({ default: module.DailyCenter })));

export function ReportsPage({ onNavigate, active = true, initialReportTab, initialReportFrom, initialReportTo, initialReportAll = false }: { onNavigate?: (key: string) => void; active?: boolean; initialReportTab?: "commission" | "my-earnings"; initialReportFrom?: string; initialReportTo?: string; initialReportAll?: boolean }) {
  const mobile = useH5Viewport();
  const { can, dataOwnerKey } = useSession();
  const financial = can("finance.read");
  const [myEarnings, setMyEarnings] = useState(initialReportTab === "my-earnings");
  const [stockFromOverview, setStockFromOverview] = useState(false);
  const [requestedTab, setRequestedTab] = useState(initialReportTab === "commission" || myEarnings ? "commission" : "data-center");
  const periodState = useBusinessPeriod();
  // 仅在概况与损益间复用图表，其他报表切离后重置筛选和下钻状态。
  const [previous, setPrevious] = useState<string>();
  // 跨组切换会卸载整个报表，只在父层记住离开的身份和期间，不保留工资数据。
  const [lastPayroll, setLastPayroll] = useState<string>();
  const payrollKey = JSON.stringify([dataOwnerKey, periodState.period?.from, periodState.period?.to]);
  const setActiveTab = (key: string) => {
    if (key !== requestedTab) {
      if (requestedTab === "payroll") setLastPayroll(payrollKey);
      const reuse = (key === "pnl" && requestedTab === "data-center") || (key === "data-center" && requestedTab === "pnl");
      setPrevious(reuse ? requestedTab : undefined);
    }
    setStockFromOverview(false);
    setRequestedTab(key);
  };
  const entryKey = JSON.stringify([initialReportTab, initialReportFrom, initialReportTo, initialReportAll]);
  const [appliedEntry, setAppliedEntry] = useState<string | null>(null);
  useEffect(() => {
    // keep-alive 下离开经营中心时保留个人视图，避免隐藏页在切换期间改请求口径；
    // 重新激活后再按 URL 入口决定是「我的收益」还是完整分润对账。
    if (!active) {
      setPrevious(undefined);
      setAppliedEntry(null);
      return;
    }
    if (!periodState.ready || appliedEntry === entryKey) return;
    setMyEarnings(initialReportTab === "my-earnings");
    if (initialReportAll) {
      periodState.useAllPeriods();
    } else if (initialReportFrom && initialReportTo && dayjs(initialReportFrom).isValid() && dayjs(initialReportTo).isValid() && initialReportFrom <= initialReportTo) {
      periodState.setPeriod({ from: initialReportFrom, to: initialReportTo });
    }
    if (initialReportTab === "commission" || initialReportTab === "my-earnings") setRequestedTab("commission");
    setAppliedEntry(entryKey);
  }, [active, initialReportTab, initialReportFrom, initialReportTo, initialReportAll, periodState.ready, appliedEntry, entryKey]);
  const reportRange: ReportRange = {
    params: periodState.period ?? {},
    picker: <BusinessPeriodPicker showPresetsOutsideFilter label="报表日期区间" state={periodState} />,
    showAll: periodState.useAllPeriods,
  };
  // 仅经营概况首屏完成后，按当前授权与账期空闲预读相邻页。团队筛选有独立查询键。
  const warmDaily = useCallback(async () => {
    if (!periodState.period || !navigator.onLine || !canWarmModules(false) || import.meta.env.MODE === "guest") return;
    const query = dailyTrendRange(mobile, periodState.period);
    if (query.sharedPeriod) await reportsApi.dailyPnl(query.params);
  }, [mobile, periodState.period]);
  const entryReady = periodState.ready && appliedEntry === entryKey;
  const preparing = active && !entryReady && !periodState.error;
  const allGroups = [
    { key: "overview", label: "经营总览", tabs: [
      { key: "data-center", label: "经营概况", render: () => <DataCenterPanel preparing={preparing} onOpenPnl={() => setActiveTab("pnl")} onOpenStock={() => { setActiveTab("stock"); setStockFromOverview(true); }} onNavigate={onNavigate} range={reportRange} /> },
      { key: "daily", preload: DailyCenter.preload, label: "每日经营", render: () => <DailyCenter range={reportRange} /> },
      { key: "pnl", preload: OperatingPnl.preload, label: "经营损益", render: () => <OperatingPnl range={reportRange} /> },
    ] },
    { key: "business", label: "业务分析", tabs: [
      { key: "business-pnl", preload: BusinessPnl.preload, label: "业务类型", render: () => <BusinessPnl range={reportRange} /> },
      { key: "profit", preload: OrderProfit.preload, label: "订单利润", render: () => <OrderProfit range={reportRange} /> },
      { key: "customer", label: "客户分析" },
      { key: "game", label: "游戏分析" },
      { key: "channel", label: "渠道分析" },
    ] },
    { key: "assets", label: "资金与库存", tabs: [
      { key: "efficiency", label: "资金效率" },
      { key: "stock", label: "库存分析" },
      { key: "age", label: "库龄分析" },
      { key: "risk", label: "亏损分析" },
    ] },
    { key: "people", label: "人员业绩", tabs: [
      { key: "ranking", label: "业绩排行榜" },
      { key: "performance", label: "业绩明细" },
      { key: "commission", preload: Commission.preload, label: "分润对账", render: () => <Commission range={reportRange} mine={myEarnings} onMineChange={setMyEarnings} /> },
    ] },
    { key: "payroll", label: "人员薪资", tabs: [
      { key: "payroll", label: "人员薪资", preload: PayrollExpenses.preload, render: () => <PayrollExpenses range={reportRange} revisiting={lastPayroll === payrollKey} /> },
    ] },
    { key: "investment", label: "投资与收益", tabs: [
      { key: "investment", preload: Investment.preload, label: "投资与收益", render: () => <Investment range={reportRange} /> },
    ] },
  ] as const;
  const groups = allGroups.map(group => ({
    ...group,
    tabs: group.tabs.filter(tab => {
      if (tab.key === "investment") return can("investment.read");
      if (tab.key === "payroll") return import.meta.env.MODE !== "guest" && financial &&
        can("report.pnl.read") && can("payroll.read") && can("payroll.read.all");
      if (group.key === "people" && import.meta.env.MODE === "guest") return false;
      if (tab.key === "commission") return can("report.read");
      const required = tab.key === "pnl" ? "report.pnl.read" : tab.key === "profit" ? "report.profit.read"
        : group.key === "people" ? "report.performance.read" : "report.read";
      return financial && can(required);
    }).map(tab => ({ ...tab, warm: "preload" in tab ? tab.preload : "render" in tab ? undefined : AnalysisReport.preload })),
  })).filter(group => group.tabs.length);
  const current = groups.find(group => group.tabs.some(tab => tab.key === requestedTab)) ?? groups[0];
  if (!current) return <p role="status">
    暂无可查看的经营报表。<a href="#/workbench">返回工作台</a>
  </p>;
  const selected = current.tabs.find(tab => tab.key === requestedTab) ?? current.tabs[0];
  const activeTab = selected.key;
  const warmPanels: Array<() => Promise<void>> = groups.flatMap(group => group.tabs.flatMap(tab =>
    tab.key !== activeTab && tab.warm ? [tab.warm] : []));
  if (activeTab === "data-center" && current.tabs.some(tab => tab.key === "daily")) warmPanels.unshift(warmDaily);

  function reportContent(tab: typeof selected) {
    const shown = tab.key === activeTab;
    if (!shown && tab.key !== previous) return null;
    return <RetainedPanel key={dataOwnerKey} active={active && shown}>
      <ReportsActiveContext.Provider value={active && entryReady && shown}>
        <PanelPreloads.Provider value={active && entryReady && shown ? warmPanels : []}>
          <div hidden={!entryReady && !preparing} aria-busy={preparing} className={entryReady && tab.key === "ranking" && !mobile ? "ui-stack" : undefined}>
            <DataTableLoadingProvider preparing={preparing}>
              <Suspense fallback={preparing ? <DetailLoading compact message="正在准备报表…" /> : <PageLoading />}>
                {"render" in tab ? tab.render() : <AnalysisReport key={tab.key} dimension={tab.key} titleInTab range={tab.key === "stock" && stockFromOverview ? {
                  ...reportRange, toolbarAction: <PermissionButton type="link" permission="inventory.read"
                    onClick={() => setActiveTab("data-center")}>返回经营总览</PermissionButton>,
                } : reportRange} />}
              </Suspense>
            </DataTableLoadingProvider>
          </div>
        </PanelPreloads.Provider>
      </ReportsActiveContext.Provider>
    </RetainedPanel>;
  }

  return (
    <section className={mobile ? "ui-stack h5-reports h5-report-layout" : "ui-stack desktop-center operations-desktop"}>
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      <Tabs className="ui-center-tabs" activeKey={current.key}
        onChange={key => {
          const first = groups.find(group => group.key === key)!.tabs[0];
          // 仅预读点击后实际展示的授权首屏。面板挂载后复用同参 GET。
          if (active && entryReady && import.meta.env.MODE !== "guest") {
            if (first.key === "business-pnl") {
              void reportsApi.businessPnl(reportRange.params).catch(() => undefined);
            } else if (first.key === "ranking") {
              const { pageSize } = cachedListDefaults("RPT_ANALYSIS_RANKING", 20);
              void reportsApi.analysis("ranking", { ...reportRange.params, limit: pageSize, offset: 0 }).catch(() => undefined);
            }
          }
          setActiveTab(first.key);
        }}
        items={groups.map(group => ({
          key: group.key, label: preloadLabel(group.label, group.tabs[0].warm),
          children: current.key === group.key &&
            (group.key === group.tabs[0].key ? reportContent(group.tabs[0]) :
            <Tabs className="report-subtabs" activeKey={activeTab} onChange={setActiveTab}
              items={group.tabs.map(tab => ({
                key: tab.key, label: preloadLabel(tab.label, tab.warm),
                children: reportContent(tab),
              }))} />
          ),
        }))} />
    </section>
  );
}
