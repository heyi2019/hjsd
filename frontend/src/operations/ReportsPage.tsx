/** 经营中心：经营损益 / 分润对账 / 数据中心（RPT-01）。
 * 各报表视图拆到 ./reports/*.tsx（导出按钮在各自页内），本文件只留 Tab 壳。
 * 统计周期与工作台共享。 */
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/shared/ui/H5ReportLayout.css";
import "@h5/operations/reports/H5Reports.css";
import "@h5/operations/reports/commission/H5Commission.css";
import "./ReportsPage.css";
import "@h5/operations/reports/H5ReportNavigation.css";
import { Tabs } from "antd";
import dayjs from "dayjs";
import { useEffect, useState } from "react";
import { DataCenterPanel } from "./reports/DataCenterPanel";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";
import { ErrorBanner } from "../shared/ui";
import { DataTableLoadingProvider } from "../shared/ui/DataTable";
import { Commission } from "./reports/commission/CommissionReport";
import { OrderProfit } from "./reports/profit/OrderProfitReport";
import { OperatingPnl } from "./reports/profit/OperatingPnlReport";
import { BusinessPnl } from "./reports/profit/BusinessPnlReport";
import { AnalysisReport } from "./reports/AnalysisReport";
import { DailyCenter } from "./reports/daily/DailyCenter";
import { type ReportRange, ReportsActiveContext } from "./reports/shared";

export function ReportsPage({ onNavigate, active = true, initialReportTab, initialReportFrom, initialReportTo, initialReportAll = false }: { onNavigate?: (key: string) => void; active?: boolean; initialReportTab?: "commission" | "my-earnings"; initialReportFrom?: string; initialReportTo?: string; initialReportAll?: boolean }) {
  const mobile = useH5Viewport();
  const [myEarnings, setMyEarnings] = useState(initialReportTab === "my-earnings");
  const [activeTab, setActiveTab] = useState(initialReportTab === "commission" || myEarnings ? "commission" : "data-center");
  const periodState = useBusinessPeriod();
  const entryKey = JSON.stringify([initialReportTab, initialReportFrom, initialReportTo, initialReportAll]);
  const [appliedEntry, setAppliedEntry] = useState<string | null>(null);
  useEffect(() => {
    // keep-alive 下离开经营中心时保留个人视图，避免隐藏页在切换期间改请求口径；
    // 重新激活后再按 URL 入口决定是「我的收益」还是完整分润对账。
    if (!active) {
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
    if (initialReportTab === "commission" || initialReportTab === "my-earnings") setActiveTab("commission");
    setAppliedEntry(entryKey);
  }, [active, initialReportTab, initialReportFrom, initialReportTo, initialReportAll, periodState.ready, appliedEntry, entryKey]);
  const reportRange: ReportRange = {
    params: periodState.period ?? {},
    picker: <BusinessPeriodPicker label="报表日期区间" state={periodState} />,
    showAll: periodState.useAllPeriods,
  };
  const groups = [
    { key: "overview", label: "经营总览", tabs: [
      { key: "data-center", label: "经营概况", render: () => <DataCenterPanel onNavigate={onNavigate} range={reportRange} /> },
      { key: "daily", label: "每日经营", render: () => <DailyCenter range={reportRange} /> },
      { key: "pnl", label: "经营损益", render: () => <OperatingPnl range={reportRange} /> },
    ] },
    { key: "business", label: "业务分析", tabs: [
      { key: "business-pnl", label: "业务类型", render: () => <BusinessPnl range={reportRange} /> },
      { key: "profit", label: "订单利润", render: () => <OrderProfit range={reportRange} /> },
      { key: "customer", label: "客户分析" },
      { key: "game", label: "游戏分析" },
      { key: "channel", label: "渠道分析" },
    ] },
    { key: "assets", label: "资金与库存", tabs: [
      { key: "efficiency", label: "资金效率" },
      { key: "stock", label: "库存分析" },
      { key: "age", label: "库龄分析" },
      { key: "risk", label: "风险分析" },
    ] },
    { key: "people", label: "人员业绩", tabs: [
      { key: "ranking", label: "人员排名" },
      { key: "performance", label: "业绩明细" },
      { key: "commission", label: "分润对账", render: () => <Commission range={reportRange} mine={myEarnings} onMineChange={setMyEarnings} /> },
    ] },
  ] as const;
  const current = groups.find(group => group.tabs.some(tab => tab.key === activeTab)) ?? groups[0];
  const selected = current.tabs.find(tab => tab.key === activeTab) ?? current.tabs[0];
  const entryReady = periodState.ready && appliedEntry === entryKey;
  const preparing = active && !entryReady && !periodState.error;

  return (
    <ReportsActiveContext.Provider value={active && entryReady}>
    <section className={mobile ? "ui-stack h5-reports h5-report-layout" : "ui-stack desktop-center operations-desktop"}>
      <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
      {preparing ? <div role="status">正在准备报表…</div> : null}
      <Tabs className="ui-center-tabs" activeKey={current.key}
        onChange={key => setActiveTab(groups.find(group => group.key === key)!.tabs[0].key)}
        items={groups.map(group => ({
          key: group.key, label: group.label,
          children: current.key === group.key && (
            <Tabs className="report-subtabs" activeKey={activeTab} onChange={setActiveTab}
              items={current.tabs.map(({ key, label }) => ({
                key, label,
                children: key === activeTab && (
                  <div hidden={!entryReady && !preparing}>
                    <DataTableLoadingProvider preparing={preparing}>
                      {"render" in selected ? selected.render() : <AnalysisReport key={selected.key} dimension={selected.key} range={reportRange} />}
                    </DataTableLoadingProvider>
                  </div>
                ),
              }))} />
          ),
        }))} />
    </section>
    </ReportsActiveContext.Provider>
  );
}
