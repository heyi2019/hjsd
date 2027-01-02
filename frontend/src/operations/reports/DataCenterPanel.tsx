import { usePanelPreload } from "@/shared/hooks/useIdlePreload";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
/** 数据中心：订单、三类成本与经营利润构成总览；资金明细仍归资金中心负责。 */
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import "@h5/operations/reports/data_center/H5DataCenter.css";
import { H5ReportHint } from "@h5/operations/reports/H5ReportHint";
import { validOverview } from "./reportValidation";
import { H5PeriodFilterBar } from "@h5/shared/ui/H5PeriodFilterBar";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { OutstandingDepositsModal } from "./OutstandingDepositsModal";
import { useSession } from "@/shared/state/session";
import { cloneElement, useCallback, useContext, useEffect, useRef, useState } from "react";
import { OrderProfit } from "./profit/OrderProfitReport";
import { MonthlyPnl } from "./profit/MonthlyPnlReport";
import { ProfitWaterfall } from "./profit/ProfitWaterfall";
import { ReportDetailModal } from "./ReportDetailModal";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { peekReport, reportsApi } from "../../shared/api/reports.api";
import { money } from "../../shared/lib/format";
import type { DataCenterSummary } from "../../shared/api/types/reporting";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { ReportsActiveContext, type ReportRange, useReport } from "./shared";
import {
  EntryCard,
  EntryRow,
  ErrorBanner,
  HelpHint,
  MoneyText,
  StatRow,
  PermissionButton,
} from "../../shared/ui";

export function DataCenterPanel({ onNavigate, onOpenStock, onOpenPnl, range, preparing = false }: {
  preparing?: boolean;
  onOpenPnl?: () => void;
  onOpenStock?: () => void;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  range?: ReportRange;
}) {
  const { can } = useSession();
  const [showDeposits, setShowDeposits] = useState(false);
  const canReadDeposits = can("deposit.read") || can("deposit.read.studio");
  const mobile = useH5Viewport();
  const from = range?.params.from;
  const to = range?.params.to;
  const reportParams = from || to ? { from, to } : undefined;
  const summaryReport = useReport<DataCenterSummary>(
    () => reportsApi.dataCenter(reportParams),
    [from, to],
    validOverview, true, () => peekReport("dataCenter", reportParams),
  );
  // 账期就绪前保持 PC 利润图占位，请求仍由 ReportsActiveContext 控制。
  const loading = summaryReport.loading || (preparing && !mobile);
  usePanelPreload(summaryReport.data !== null && !loading);
  const loadError = summaryReport.error;
  const reload = useCallback(() => {
    summaryReport.reload();
  }, [summaryReport.reload]);
  const summary = summaryReport.data;

  const reportActive = useContext(ReportsActiveContext);
  const ordersOrigin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!reportActive || !summary || !ordersOrigin.current) return;
    const origin = ordersOrigin.current;
    ordersOrigin.current = null;
    return focusAfterRender(origin);
  }, [reportActive, summary]);

  const orderCardsUnavailable = summary === null;
  const unavailableValue = loading ? "加载中" : loadError ? "不可用" : "—";
  const openOrders = (target: HTMLElement, inProgress = false) => {
    ordersOrigin.current = target;
    const params = new URLSearchParams({ from_overview: "1", filters: "all" });
    if (from) params.set("trade_date_from", from);
    if (to) params.set("trade_date_to", to);
    if (inProgress) params.set("status", "IN_PROGRESS");
    const query = params.toString();
    onNavigate?.(`business/ledger${query ? `?${query}` : ""}`);
  };

  const orderLinks = (
    <EntryRow>
      <EntryCard
        title="订单总数"
        icon={<span className="ui-stat__art"><OrderMetricArt inline kind="total" /></span>}
        value={summary === null ? unavailableValue : String(summary.order_count)}
        disabled={orderCardsUnavailable}
        onClick={target => openOrders(target)}
      />
      <EntryCard
        title="进行中"
        icon={<span className="ui-stat__art"><OrderMetricArt inline kind="active" /></span>}
        value={summary === null ? unavailableValue : String(summary.active_order_count)}
        help="属于全部订单"
        disabled={orderCardsUnavailable}
        onClick={target => openOrders(target, true)}
      />
    </EntryRow>
  );
  const [profitView, setProfitView] = useState<"orders" | "operating" | null>(null);
  const [detail, setDetail] = useState<{ title: string; metric: "sold_cost" | "recognized_income" | "recognized_expense" | "studio_expense" | "studio_other_income" } | null>(null);
  const openPnl = summary && can("finance.read") && can("report.pnl.read") ? onOpenPnl : undefined;
  const canReadOrders = can("finance.read") && can("report.profit.read");
  const canReadPnl = can("finance.read") && can("report.pnl.read");
  const canReadCosts = canReadPnl && canReadOrders;
  const canReadRecognized = canReadCosts && can("cashflow.read") && can("cashflow.read.studio");
  const periodLabel = from || to ? (from ?? "最早") + " 至 " + (to ?? "今天") : "全部期间";
  const labels = { studio_other_income: "工作室收入", studio_expense: "工作室支出", sold_cost: "售出成本", recognized_income: "核算收入", recognized_expense: "核算支出" };
  const openDetail = (metric: keyof typeof labels) => setDetail({ metric, title: labels[metric] + "明细 · " + periodLabel });
  const canReadStudio = can("finance.read") && can("report.pnl.read") && can("cashflow.read.studio");
  const origin = useRef<HTMLElement | null>(null);
  const enterProfit = (view: "orders" | "operating") => {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setProfitView(view);
  };
  const actions = {
    订单利润: summary && canReadOrders ? () => enterProfit("orders") : undefined,
    工作室收入: summary && canReadStudio ? () => openDetail("studio_other_income") : undefined,
    工作室支出: summary && canReadStudio ? () => openDetail("studio_expense") : undefined,
    经营利润: summary && canReadPnl ? () => enterProfit("operating") : undefined,
  };
  const childRange = { params: reportParams ?? {}, picker: null, toolbarAction:
    <PermissionButton type="link" permission="report.read" onClick={() => {
      setProfitView(null);
      focusAfterRender(origin.current);
    }}>返回经营总览</PermissionButton> };
  const child = profitView === "orders" && canReadOrders
    ? <OrderProfit range={childRange} title={"订单利润 · " + periodLabel} onChanged={reload} />
    : profitView === "operating" && canReadPnl && <MonthlyPnl range={childRange} initialMetric="operating_profit" onChanged={reload} />;
  const costCaption = <>售出成本 <MoneyText value={summary?.sold_cost} emptyText="—" /></>;
  const costEntry = <div><HelpHint label="售出成本" text={canReadCosts && (summary || (!mobile && loading))
    ? <PermissionButton permission="report.profit.read" disabled={!summary} type="link" className="report-value-link" onClick={() => openDetail("sold_cost")}>{costCaption}</PermissionButton>
    : costCaption}>
    {mobile ? <H5ReportHint kind="sold" /> : "按所选期间查售出账号成本，订单利润已包含相应支出。"}
  </HelpHint></div>;
  const ProfitAmount = openPnl ? "button" : "div";
  const flows = [
    { label: "核算收入", ...(mobile ? { labelIcon: <IndicatorArt inline kind="recognizedIncome" /> } : { icon: <IndicatorArt kind="recognizedIncome" /> }), amount: summary?.recognized_income ?? "—", onClick: summary && canReadRecognized ? () => openDetail("recognized_income") : undefined },
    { label: "核算支出", ...(mobile ? { labelIcon: <IndicatorArt inline kind="recognizedExpense" /> } : { icon: <IndicatorArt kind="recognizedExpense" /> }), amount: summary?.recognized_expense ?? "—", onClick: summary && canReadRecognized ? () => openDetail("recognized_expense") : undefined },
  ];
  const error = <ErrorBanner error={loadError} onRetry={reload} retrying={loading} />;
  const content = (
    <section className={mobile ? "ui-stack h5-data-center" : "ui-stack"}>
      {!mobile && <h2 className="ui-visually-hidden">经营概览</h2>}
      {mobile && error}
      {mobile && range?.picker && <H5PeriodFilterBar periodControl={range.picker} />}

      <section className="ui-stack" aria-label="期间经营"
        data-wide-net={mobile && money(summary?.operating_profit).length > 10 ? "" : undefined}>
        <h3><HelpHint label="期间经营" text="期间经营">
          {mobile ? <H5ReportHint kind="period" /> : "经营利润 = 订单利润 − 工作室净收支。净利润 = 订单净利润 − 工作室净收支。"}
        </HelpHint></h3>
        {mobile ? <>
          <ProfitAmount className="h5-data-center__net" onClick={openPnl}>
            <span><IndicatorArt inline kind="operatingProfit" /> 经营利润</span>
            <MoneyText value={summary?.operating_profit} tone="auto" emptyText="—" />
          </ProfitAmount>
          <StatRow className="h5-data-center__flows" items={flows} />
          {orderLinks}
        </> : <>
          <StatRow items={[
            ...flows, { label: "经营利润", icon: <IndicatorArt kind="operatingProfit" />, amount: summary?.operating_profit ?? "—", onClick: openPnl, tone: "auto" },
          ]} />
          {orderLinks}
          <ProfitWaterfall loading={loading} summary={summary} actions={actions} />
          {costEntry}
        </>}
      </section>

      <section className="ui-stack" aria-label="库存与押金">
        <h3>库存与押金</h3>
        <StatRow items={[
          { label: "在库成本", ...(mobile ? { labelIcon: <IndicatorArt inline kind="stockCost" /> } : { icon: <IndicatorArt kind="stockCost" /> }), onClick: summary && can("inventory.read") ? onOpenStock : undefined, amount: summary?.in_transit_cost ?? "—",
            hint: mobile ? <H5ReportHint kind="stock" /> : "所选期间入库且当前在库的订单，按累计支出减收入计算，不含押金收支" },
          { label: "押金占用", ...(mobile ? { labelIcon: <FinanceMetricArt inline kind="held" /> } : { icon: <FinanceMetricArt kind="held" /> }), onClick: summary && canReadDeposits ? () => setShowDeposits(true) : undefined, amount: canReadDeposits ? summary?.deposit_held ?? "—" : "—",
            hint: mobile ? <H5ReportHint kind="deposit" /> : "当前可见账簿和资金账户截至今日的在押余额，不受报表期间影响" },
        ]} />
      </section>

      {mobile ? <section className="ui-stack" aria-label="经营利润构成">
        <h3><HelpHint label="经营利润构成" text="经营利润构成">经营利润 = 订单利润 − 工作室净收支。工作室净收支 = 工作室支出 − 工作室收入。</HelpHint></h3>
        <StatRow items={[
          { label: "订单利润", labelIcon: <IndicatorArt inline kind="orderProfit" />, onClick: actions.订单利润, amount: summary?.account_sale_profit ?? "—" },
          { label: "工作室收入", labelIcon: <FinanceMetricArt inline kind="studioIn" />, onClick: actions.工作室收入, amount: summary?.studio_other_income ?? "—" },
          { label: "工作室支出", labelIcon: <FinanceMetricArt inline kind="studioOut" />, onClick: actions.工作室支出, amount: summary?.studio_cost ?? "—" },
          { label: "经营利润", labelIcon: <IndicatorArt inline kind="operatingProfit" />, onClick: actions.经营利润, amount: summary?.operating_profit ?? "—", tone: "auto" },
        ]} />
        {costEntry}
      </section> : null}

    </section>
  );
  return <>{child}<div hidden={Boolean(child)}>
    {/* 明细独立于两端的页面容器，跨越断点时保留展开行与当前流水。 */}
    {showDeposits && canReadDeposits && <OutstandingDepositsModal onChanged={reload} onClose={() => setShowDeposits(false)} />}
    {detail && (detail.metric === "sold_cost" ? canReadCosts : detail.metric.startsWith("studio_") ? canReadStudio : canReadRecognized) && <ReportDetailModal selection={detail} period={reportParams ?? {}}
      monthlyAmount={summary?.[detail.metric === "studio_expense" ? "studio_cost" : detail.metric]}
      amountLabel={"期间" + labels[detail.metric]} onChanged={reload} onClose={() => setDetail(null)} />}
    <RetainedPanel viewOnly active={reportActive}>{mobile ? content : (
      <ListPanelCard desktopLayout="summary" className="report-data-center" title="经营总览" hideTitle
        notices={error} periodControl={range?.picker && cloneElement(range.picker, { part: "presets" })}>
        {content}
      </ListPanelCard>
    )}</RetainedPanel>
  </div></>;
}
