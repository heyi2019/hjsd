import { PermissionButton } from "@/shared/ui/PermissionButton";
import { validOverview } from "./reportValidation";
/** 数据中心：订单、三类成本与利润构成总览；资金明细仍归资金中心负责。 */
import { Card, Space } from "antd";
import { useCallback } from "react";
import { MetricBars, MetricRing } from "../../shared/ui/MetricCharts";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { reportsApi } from "../../shared/api/reports.api";
import type { DataCenterSummary } from "../../shared/api/types/reporting";
import type { BusinessCenterEntryTab } from "../../business/businessCenter";
import { type ReportRange, useReport } from "./shared";
import {
  EntryCard,
  EntryRow,
  ErrorBanner,
  HelpHint,
  StatRow,
} from "../../shared/ui";

export function DataCenterPanel({ onNavigate, onOpenReport, range }: { onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void; onOpenReport?: (tab: "profit" | "pnl" | "commission") => void; range?: ReportRange }) {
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
          value={summary === null ? unavailableValue : String(summary.order_count)}
          disabled={orderCardsUnavailable}
          onClick={() => openOrders()}
        />
        <EntryCard
          title="进行中"
          value={summary === null ? unavailableValue : String(summary.active_order_count)}
          help="属于全部订单"
          disabled={orderCardsUnavailable}
          onClick={() => openOrders(true)}
        />
      </EntryRow>

  );
  return (
    <Card className="glass report-data-center" title={<h2 className="ui-card-heading">经营总览</h2>}>
    <section className="ui-stack">
      <ErrorBanner error={loadError} onRetry={reload} retrying={loading} />

      {range ? <Space className="ui-filter-bar">{range.picker}</Space> : null}

      <section className="ui-stack" aria-label="期间经营">
      <h3>期间经营<HelpHint label="期间经营">核算收入 − 核算支出 = 净利润；排除押金和内部划转，包含符合利润口径的非现金项目。</HelpHint></h3>
      {mobile && orderLinks}
      <StatRow illustrations={["wallet", "coins", "chart"]} items={[
        { label: "核算收入", amount: summary?.recognized_income ?? "—" },
        { label: "核算支出", amount: summary?.recognized_expense ?? "—" },
        { label: "净利润", amount: summary?.net_profit ?? "—", tone: "auto" },
      ]} />
      {!mobile && <>
        {summary && <div className="desktop-visuals">
          <MetricBars title="经营利润分析" items={[
            { label: "售出订单利润", value: summary.account_sale_profit },
            { label: "其他收入", value: summary.studio_other_income },
            { label: "工作室支出", value: summary.studio_cost },
            { label: "经营结余", value: summary.profit },
          ]} />
          <MetricRing title="期间订单" items={[
            { label: "进行中订单", value: summary.active_order_count },
            { label: "其他订单", value: summary.order_count - summary.active_order_count },
          ]} />
        </div>}
        {orderLinks}
      </>}
      {onOpenReport ? <Space wrap>
        <PermissionButton permission="report.read" onClick={() => onOpenReport("profit")}>查看订单利润</PermissionButton>
        <PermissionButton permission="report.read" onClick={() => onOpenReport("pnl")}>查看经营损益</PermissionButton>
        <PermissionButton permission="report.read" onClick={() => onOpenReport("commission")}>查看分润对账</PermissionButton>
      </Space> : null}
      </section>

      <section className="ui-stack" aria-label="库存与押金">
        <h3>库存与押金</h3>
        <StatRow illustrations={["wallet", "shield"]} items={[
          { label: "在途成本", amount: summary?.in_transit_cost ?? "—", hint: "所选期间入库、当前仍在库" },
          { label: "押金占用", amount: summary?.deposit_held ?? "—", hint: "截至今日；部分押金可能已包含在在途成本中" },
        ]} />
      </section>

      {mobile ? <section className="ui-stack data-center-profit" aria-label="利润构成">
        <h3>利润构成<HelpHint label="利润构成">订单利润 + 工作室其他收入 − 工作室成本 = 经营利润。净利润包含符合条件的其他独立收支，并排除押金和内部划转；与经营利润的统计范围不同。</HelpHint></h3>
        <StatRow
        items={[
          { label: "售出成本", amount: summary?.sold_cost ?? "—" },
          { label: "工作室成本", amount: summary?.studio_cost ?? "—" },
          { label: "订单利润", amount: summary?.account_sale_profit ?? "—", tone: "auto" },
          { label: "工作室其他收入", amount: summary?.studio_other_income ?? "—", tone: "auto" },
          { label: "利润", amount: summary?.profit ?? "—", tone: "auto" },
        ]}
        />
      </section> : <>
        <h3>利润构成<HelpHint label="利润构成">订单利润 + 工作室其他收入 − 工作室成本 = 经营利润。净利润包含符合条件的其他独立收支，并排除押金和内部划转；与经营利润的统计范围不同。</HelpHint></h3>
        <StatRow items={[
          { label: "订单利润", amount: summary?.account_sale_profit ?? "—", tone: "auto" },
          { label: "工作室其他收入", amount: summary?.studio_other_income ?? "—", tone: "auto" },
          { label: "工作室成本", amount: summary?.studio_cost ?? "—" },
          { label: "经营利润", amount: summary?.profit ?? "—", tone: "auto" },
        ]} />
        <StatRow items={[
          { label: "售出成本", amount: summary?.sold_cost ?? "—", hint: "辅助指标；订单利润已按订单全部收支计算，请勿重复扣减" },
        ]} />
      </>}

    </section>
    </Card>
  );
}
