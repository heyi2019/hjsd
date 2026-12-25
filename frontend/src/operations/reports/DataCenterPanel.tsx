/** 数据中心：订单、三类成本与经营利润构成总览；资金明细仍归资金中心负责。 */
import { ClockCircleOutlined, ProfileOutlined } from "@ant-design/icons";
import "@h5/operations/reports/data_center/H5DataCenter.css";
import { validOverview } from "./reportValidation";
import { H5PeriodFilterBar } from "@h5/shared/ui/H5PeriodFilterBar";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { OutstandingDepositsModal } from "./OutstandingDepositsModal";
import { useSession } from "@/shared/state/session";
import { useCallback, useState } from "react";
import { ProfitWaterfall } from "./profit/ProfitWaterfall";
import { ReportDetailModal } from "./ReportDetailModal";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { reportsApi } from "../../shared/api/reports.api";
import { money } from "../../shared/lib/format";
import type { DataCenterSummary } from "../../shared/api/types/reporting";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { type ReportRange, useReport } from "./shared";
import {
  EntryCard,
  EntryRow,
  ErrorBanner,
  HelpHint,
  MoneyText,
  StatRow,
  PermissionButton,
} from "../../shared/ui";

export function DataCenterPanel({ onNavigate, onOpenStock, onOpenPnl, range }: { onOpenPnl?: () => void; onOpenStock?: () => void; onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void; range?: ReportRange }) {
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
    validOverview,
  );
  const loading = summaryReport.loading;
  const loadError = summaryReport.error;
  const reload = useCallback(() => {
    summaryReport.reload();
  }, [summaryReport.reload]);
  const summary = summaryReport.data;

  const orderCardsUnavailable = summary === null;
  const unavailableValue = loading ? "加载中" : loadError ? "不可用" : "—";
  const openOrders = (inProgress = false) => {
    const params = new URLSearchParams();
    if (from) params.set("trade_date_from", from);
    if (to) params.set("trade_date_to", to);
    if (inProgress) params.set("status", "IN_PROGRESS");
    if (!from && !to && !inProgress) params.set("filters", "all");
    const query = params.toString();
    onNavigate?.(`business/ledger${query ? `?${query}` : ""}`);
  };

  const orderLinks = (
    <EntryRow>
      <EntryCard
        title="订单总数"
        icon={mobile && <ProfileOutlined aria-hidden />}
        value={summary === null ? unavailableValue : String(summary.order_count)}
        disabled={orderCardsUnavailable}
        onClick={() => openOrders()}
      />
      <EntryCard
        title="进行中"
        icon={mobile && <ClockCircleOutlined aria-hidden />}
        value={summary === null ? unavailableValue : String(summary.active_order_count)}
        help="属于全部订单"
        disabled={orderCardsUnavailable}
        onClick={() => openOrders(true)}
      />
    </EntryRow>
  );
  const [detail, setDetail] = useState<{ title: string; metric: "sold_cost" | "recognized_income" | "recognized_expense" } | null>(null);
  const openPnl = summary && can("finance.read") && can("report.pnl.read") ? onOpenPnl : undefined;
  const canReadCosts = can("report.pnl.read") && can("finance.read") && can("report.profit.read");
  const canReadRecognized = canReadCosts && can("cashflow.read") && can("cashflow.read.studio");
  const periodLabel = from || to ? (from ?? "最早") + " 至 " + (to ?? "今天") : "全部期间";
  const labels = { sold_cost: "售出成本", recognized_income: "核算收入", recognized_expense: "核算支出" };
  const openDetail = (metric: keyof typeof labels) => setDetail({ metric, title: labels[metric] + "明细 · " + periodLabel });
  const costCaption = <>期间售出成本 <MoneyText value={summary?.sold_cost} emptyText="—" /></>;
  const costEntry = <div>{summary && canReadCosts
    ? <PermissionButton permission="report.profit.read" type="link" className="report-value-link" onClick={() => openDetail("sold_cost")}>{costCaption}</PermissionButton>
    : costCaption} <HelpHint label="期间售出成本">按所选期间查售出账号成本，订单利润已包含相应支出。</HelpHint></div>;
  const NetAmount = openPnl ? "button" : "div";
  const flows = [
    { label: "核算收入", amount: summary?.recognized_income ?? "—", onClick: summary && canReadRecognized ? () => openDetail("recognized_income") : undefined },
    { label: "核算支出", amount: summary?.recognized_expense ?? "—", onClick: summary && canReadRecognized ? () => openDetail("recognized_expense") : undefined },
  ];
  const error = <ErrorBanner error={loadError} onRetry={reload} retrying={loading} />;
  const content = (
    <section className={mobile ? "ui-stack h5-data-center" : "ui-stack"}>
      {showDeposits && canReadDeposits && <OutstandingDepositsModal onClose={() => setShowDeposits(false)} />}
      {detail && (detail.metric === "sold_cost" ? canReadCosts : canReadRecognized) && <ReportDetailModal selection={detail} period={reportParams ?? {}}
        monthlyAmount={summary?.[detail.metric]}
        amountLabel={"期间" + labels[detail.metric]} onChanged={reload} onClose={() => setDetail(null)} />}
      {mobile && error}
      {mobile && range?.picker && <H5PeriodFilterBar periodControl={range.picker} />}

      <section className="ui-stack" aria-label="期间经营"
        data-wide-net={mobile && money(summary?.net_profit).length > 10 ? "" : undefined}>
        <h3>期间经营<HelpHint label="期间经营">核算收入 − 核算支出 = 净利润；计入符合条件的独立收支和非现金项目，排除押金、内部划转和资本收支。</HelpHint></h3>
        {mobile ? <>
          <NetAmount className="h5-data-center__net" onClick={openPnl}>
            <span>净利润</span>
            <MoneyText value={summary?.net_profit} tone="auto" emptyText="—" />
          </NetAmount>
          <StatRow className="h5-data-center__flows" items={flows} />
          {orderLinks}
        </> : <>
          <StatRow illustrations={["wallet", "coins", "chart"]} items={[
            ...flows, { label: "净利润", amount: summary?.net_profit ?? "—", onClick: openPnl, tone: "auto" },
          ]} />
          {orderLinks}
          <ProfitWaterfall summary={summary} />
          {costEntry}
        </>}
      </section>

      <section className="ui-stack" aria-label="库存与押金">
        <h3>库存与押金</h3>
        <StatRow illustrations={mobile ? undefined : ["wallet", "shield"]} items={[
          { label: "期内入库仍在库成本", onClick: summary && can("inventory.read") ? onOpenStock : undefined, amount: summary?.in_transit_cost ?? "—", hint: "所选期间入库且当前在库的订单，按累计支出减收入计算，不含押金收支" },
          { label: "今日押金占用", onClick: summary && canReadDeposits ? () => setShowDeposits(true) : undefined, amount: canReadDeposits ? summary?.deposit_held ?? "—" : "—", hint: "当前可见账簿和资金账户截至今日的在押余额，不受报表期间影响" },
        ]} />
      </section>

      {mobile ? <section className="ui-stack" aria-label="经营利润构成">
        <h3>经营利润构成<HelpHint label="经营利润构成">经营利润 = 订单利润 + 工作室净额。工作室净额 = 工作室收入 − 工作室支出。</HelpHint></h3>
        <StatRow items={[
          { label: "订单利润", amount: summary?.account_sale_profit ?? "—" },
          { label: "工作室收入", amount: summary?.studio_other_income ?? "—" },
          { label: "工作室支出", amount: summary?.studio_cost ?? "—" },
          { label: "经营利润", amount: summary?.operating_profit ?? "—", tone: "auto" },
        ]} />
        {costEntry}
      </section> : null}

    </section>
  );
  return mobile ? content : (
    <ListPanelCard desktopLayout="summary" className="report-data-center" title="经营总览"
      notices={error} periodControl={range?.picker} collapseDesktopFilters>
      {content}
    </ListPanelCard>
  );
}
