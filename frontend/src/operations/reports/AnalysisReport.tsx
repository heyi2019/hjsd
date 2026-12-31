import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { Segmented } from "antd";
import { CycleTrendChart } from "./charts/CycleTrendChart";
import { BuyerTrendChart } from "./charts/BuyerTrendChart";
import { LossTrendChart } from "./charts/LossTrendChart";
import { StockCostChart } from "./charts/StockCostChart";
import { ReportBars } from "./charts/ReportBars";
import { money as formatMoney } from "@/shared/lib/format";
import { OrderProfit } from "./profit/OrderProfitReport";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { CustomerBuyersModal } from "./CustomerBuyersModal";
import { PerformanceOrdersModal, type PerformanceSelection } from "./PerformanceOrdersModal";
import { ReportDetailModal, type DetailSelection } from "./ReportDetailModal";
import { cloneElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useFilterPagination } from "../../shared/hooks/useFilterPagination";
import { usePageCorrection } from "../../shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AnalysisLabel } from "@h5/operations/reports/H5AnalysisLabel";
import type { ColumnsType } from "antd/es/table";
import { peekReport, reportsApi } from "@/shared/api/reports.api";
import type { AnalysisDimension, AnalysisRow } from "@/shared/api/types/reporting";
import { useGameReferences } from "@/shared/hooks/useGameReferences";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { ORDER_TYPE_LABEL } from "@/shared/lib/labels";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useSession } from "@/shared/state/session";
import { ReportExportButton } from "./ReportExportButton";
import { reportMonthPeriod, ReportEmpty, type ReportRange, useReport } from "./shared";

const profitMetrics = [
  ["count", "订单数"], ["income", "收入"], ["cost", "支出"], ["profit", "订单利润"],
  ["average", "单均利润"], ["losses", "亏损单数"],
] as const;
const marginMetrics = [...profitMetrics, ["rate", "利润率"]] as const;
const efficiencyMetrics = [...profitMetrics, ["rate", "成本回报率"], ["days", "平均周期（天）"]] as const;
const rankingMetrics = [["profit", "个人业绩"], ["count", "参与订单数"], ["average", "单均业绩"]] as const;
const performanceMetrics = [...rankingMetrics, ["income", "分摊收入"], ["cost", "分摊支出"], ["losses", "亏损单数"], ["rate", "利润率"]] as const;
const lossMetrics = [["count", "亏损单数"], ["profit", "亏损总额"], ["average", "单均亏损"]] as const;
const inventoryMetrics = [
  ["count", "在库数"], ["cost", "在库占用"], ["days", "平均库龄（天）"], ["overdue", "超过 30 天"],
] as const;

const compactSummary: Partial<Record<AnalysisDimension, readonly string[]>> = {
  customer: ["name", "buyer_count", "count", "profit"],
  game: ["name", "profit", "count", "rate"],
  channel: ["name", "profit", "count", "rate"],
  efficiency: ["name", "rate", "days", "profit"],
  risk: ["name", "profit", "count", "average"],
  performance: ["name", "profit", "count", "average"],
};

const emptyMessages: Partial<Record<AnalysisDimension, string>> = {
  customer: "所选期间暂无可统计的买家订单",
  game: "所选期间暂无按游戏统计的已核算订单",
  channel: "所选期间暂无按渠道区服统计的已核算订单",
  efficiency: "所选期间暂无可计算资金效率的订单",
  stock: "所选期间入库的订单中，目前没有在库订单",
  age: "所选入库日期范围内暂无在库订单",
  risk: "所选期间暂无已核算的亏损订单",
  ranking: "所选期间暂无已确认且有员工份额的业绩",
  performance: "所选期间暂无可按人员和业务类型分摊的业绩",
};

const descriptions = {
  game: ["游戏分析", "游戏", "按已核算订单的游戏分组，按利润从高到低排列。", marginMetrics],
  channel: ["渠道分析", "渠道区服", "统计账号的渠道区服，不代表获客来源。", marginMetrics],
  customer: ["客户分析", "购买频次", "按期内已核算订单的买家或分期客户统计订单数，多买家订单单列，不参与购买次数判定。买家数按客户去重，多买家和未关联订单留空。", [["buyer_count", "买家数"], ...marginMetrics]],
  efficiency: ["资金效率", "业务类型", "成本回报率为订单利润除以总支出。零本金业务及非正支出不计算。周期为交易至核算的天数。", efficiencyMetrics],
  stock: ["库存分析", "游戏", "仅统计所选期间入库且今天仍在库的订单。占用为已入账支出减收入。", inventoryMetrics],
  age: ["库龄分析", "库龄", "按今天距入库日的自然天数分组，仅统计所选期间入库且仍在库的订单。", inventoryMetrics],
  risk: ["亏损分析", "亏损业务", "仅统计所选期间已核算且利润为负的订单，亏损最多的业务排在前面，金额以负数显示。", lossMetrics],
  ranking: ["业绩排行榜", "分润人员", "按分润日期归期。个人业绩 = 整单利润 × 个人有效分润占比 ÷ 员工合计占比。仅统计已确认且有员工份额的订单。", rankingMetrics],
  performance: ["业绩明细", "分润人员 / 业务", "按分润日期、人员和业务类型统计。收支与利润按员工之间的有效分润占比分摊，同一人每单计一次。", performanceMetrics],
} as const;

export function AnalysisReport({ dimension, range, teamId, teamName, teamFilter, titleOverride, titleInTab = false }: { dimension: AnalysisDimension; range: ReportRange; teamId?: number | null; teamName?: string; teamFilter?: ReactNode; titleOverride?: string; titleInTab?: boolean }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const { picker } = range;
  const params = teamId ? { ...range.params, team_id: teamId } : range.params;
  const resetKey = JSON.stringify([dimension, params]);
  const { arrange, view } = useListViewColumns(`RPT_ANALYSIS_${dimension.toUpperCase()}`);
  const { page, pageSize, onPageChange } = useFilterPagination(resetKey, view?.page_size ?? 20);
  const [selection, setSelection] = useState<PerformanceSelection | null>(null);
  const [buyerGroup, setBuyerGroup] = useState<{ group: string; month?: string } | null>(null);
  const profitOrigin = useRef<HTMLElement | null>(null);
  const [profitGroup, setProfitGroup] = useState<AnalysisRow | null>(null);
  const [detail, setDetail] = useState<DetailSelection | null>(null);
  const [ageMetric, setAgeMetric] = useState<"cost" | "count">("cost");
  const [ageGroup, setAgeGroup] = useState<string | null>(null);
  const offset = (page - 1) * pageSize;
  const query = { ...params, limit: pageSize, offset };
  const { data, loading, error, reload, previewing } = useReport(() => reportsApi.analysis(dimension, query),
    [dimension, params.from, params.to, teamId, pageSize, offset], value => Array.isArray(value) || (Array.isArray(value?.items) && Number.isSafeInteger(value.total) && value.total >= 0),
    true, () => peekReport("analysis", { ...query, dimension }));
  const coverage = dimension === "ranking" && !Array.isArray(data) ? data?.coverage : undefined;
  const rows = Array.isArray(data) ? data.slice(offset, offset + pageSize) : data?.items;
  const resultTotal = Array.isArray(data) ? data.length : data?.total;
  const [lastTotal, setLastTotal] = useState<{ key: string; count: number }>();
  useEffect(() => {
    if (resultTotal !== undefined) setLastTotal({ key: resetKey, count: resultTotal });
  }, [resetKey, resultTotal]);
  const total = resultTotal ?? (lastTotal?.key === resetKey ? lastTotal.count : undefined);
  const correcting = usePageCorrection(page, pageSize, resultTotal, next => onPageChange(next, pageSize), { includeMobile: true });
  const { gameLabel, channelLabel } = useGameReferences(
    dimension === "game" || dimension === "channel" || dimension === "stock",
  );
  const [defaultTitle, heading, help, metrics] = descriptions[dimension];
  const title = titleOverride ?? defaultTitle;
  const inventory = dimension === "stock" || dimension === "age";
  const label = (row: AnalysisRow) => {
    if (dimension === "stock" || dimension === "game") return gameLabel(row.name);
    if (dimension === "channel") return channelLabel(row.name);
    if (dimension === "risk" || dimension === "efficiency") return ORDER_TYPE_LABEL[row.name] ?? row.name;
    return row.kind ? row.name + " / " + (ORDER_TYPE_LABEL[row.kind] ?? row.kind) : row.name;
  };
  const drill = (row: AnalysisRow, key: string, content: ReactNode) => {
    if ((dimension === "game" || dimension === "channel") && (key === "count" || key === "profit") && can("report.profit.read")) {
      return <PermissionButton className="report-value-link" type="link" permission="report.profit.read"
        onClick={event => { profitOrigin.current = event.currentTarget; setProfitGroup(row); }}>{content}</PermissionButton>;
    }
    if (dimension === "customer" && key === "buyer_count" && row.buyer_count && can("customer.read")) {
      return <PermissionButton className="report-value-link" type="link" permission="customer.read"
        onClick={() => setBuyerGroup({ group: row.key })}>{content}</PermissionButton>;
    }
    if (dimension === "customer" && key === "count" && can("report.profit.read")) {
      return <PermissionButton className="report-value-link" type="link" permission="report.profit.read" onClick={() =>
        setDetail({ dimension, group: row.key, customerOrders: true, title: row.name + " · 已核算订单" })}>{content}</PermissionButton>;
    }
    const cycle = dimension === "efficiency" && key === "days";
    const stock = inventory && (key === "count" || key === "cost" || key === "overdue" && !!row.overdue);
    const loss = dimension === "risk" && (key === "count" || key === "profit") ||
      key === "losses" && !!row.losses && dimension !== "performance";
    const permission = stock ? "inventory.read" : "report.profit.read";
    if ((!stock && !loss && !cycle) || !can(permission)) return content;
    return <PermissionButton className="report-value-link" type="link" permission={permission} onClick={() => setDetail({
      dimension, group: row.key, ...(cycle ? { cycle: true } : {}), overdue: key === "overdue",
      title: label(row) + " · " + (stock ? key === "overdue" ? "库龄超过 30 天" : "在库订单" : cycle ? "订单周期" : "亏损订单"),
    })}>{content}</PermissionButton>;
  };
  const money = (title: string, key: "profit" | "cost" | "income" | "average") => ({
    title, key, dataIndex: key, align: "right" as const,
    render: (value: string | null, row: AnalysisRow) => drill(row, key, <MoneyText value={value}
      tone={key === "profit" ? "auto" : "plain"}
      strong={key === "profit" || (inventory && key === "cost")} />),
  });
  const openPerson = (row: AnalysisRow) => setSelection({
    view: "assigned", user_id: Number(row.key.split(":")[0]), ...(row.kind ? { order_type: row.kind } : {}),
    title: label(row) + "的业绩订单",
  });
  const ranks = useMemo(() => dimension === "ranking" ? new Map(rows?.map((row, index) => [row.key, offset + index + 1])) : null, [dimension, rows, offset]);
  const numericAlign = mobile ? undefined : "right";
  const columns: ColumnsType<AnalysisRow> = [
    { title: heading, dataIndex: "name", key: "name", render: (_, row, index) => {
      const rank = ranks?.get(row.key) ?? index + 1;
      const caption = mobile ? <H5AnalysisLabel dimension={dimension} name={label(row)} index={rank - 1} />
        : <span className="analysis-label">{dimension === "ranking" && <span className="analysis-rank">{rank}</span>}{label(row)}</span>;
      return dimension === "ranking" || dimension === "performance" ? <PermissionButton className="report-value-link" permission="report.performance.read" type="link" onClick={event => { event.stopPropagation(); openPerson(row); }}>{caption}</PermissionButton> : caption;
    } },
  ];
  for (const [key, caption] of metrics) {
    if (key === "rate") {
      columns.push({ title: caption, key, dataIndex: key, align: numericAlign, render: (v: string | null) => v == null ? "—" : v + "%" });
    } else if (mobile && key === "days") {
      columns.push({ title: inventory ? "平均库龄" : "平均周期", key, dataIndex: key,
        render: (days: string | null, row) => days == null || days === "" ? "—" : drill(row, key, `${days} 天`) });
    } else if (key === "buyer_count" || key === "count" || key === "days" || key === "overdue" || key === "losses") {
      columns.push({ title: caption, key, dataIndex: key, align: numericAlign, render: (v, row) => drill(row, key, v ?? "—") });
    } else {
      columns.push(money(caption, key));
    }
  }
  const profitDetail = profitGroup && (dimension === "game" || dimension === "channel") && can("report.profit.read") && <OrderProfit isolatePeriod onChanged={reload} filterLabel={(dimension === "game" ? "游戏-" : "渠道-") + label(profitGroup)} game={dimension === "game" ? profitGroup.key : undefined} channel={dimension === "channel" ? profitGroup.key : undefined} title={label(profitGroup) + " · 订单利润"}
      range={{ ...range, toolbarAction: <PermissionButton permission="report.read" type="link" onClick={() => {
        setProfitGroup(null);
        focusAfterRender(profitOrigin.current);
      }}>返回{title}</PermissionButton> }} />;
  const hasChart = ["efficiency", "customer", "risk", "age"].includes(dimension);
  const hideRepeatedTitle = titleInTab && !inventory;
  const results = <ChartRegion loading={hasChart && loading} bypass={!hasChart}>
      {dimension === "efficiency" && (!resultTotal || (!Array.isArray(data) && Boolean(data?.cycle_months?.length))) && <div hidden={!data || Boolean(error)}><CycleTrendChart key={resetKey}
        months={(!Array.isArray(data) && data?.cycle_months) || []} inspect={month => setDetail({
          dimension, group: "", cycle: true, month, title: month + " · 订单周期",
        })} /></div>}
      {dimension === "customer" && (!resultTotal || (!Array.isArray(data) && Boolean(data?.buyer_months))) && <div hidden={!data || Boolean(error)}><BuyerTrendChart key={resetKey}
        months={(!Array.isArray(data) && data?.buyer_months) || []} total={(!Array.isArray(data) && data?.distinct_buyers) || 0}
        inspect={month => setBuyerGroup({ group: "成交买家", month })} /></div>}
      {dimension === "risk" && (!resultTotal || (!Array.isArray(data) && Boolean(data?.loss_days?.length))) && <div hidden={!data || Boolean(error)}><LossTrendChart key={resetKey}
        longPeriod={!params.from || !params.to || Date.parse(params.to) - Date.parse(params.from) >= 31 * 86400000}
        days={(!Array.isArray(data) && data?.loss_days) || []} inspect={(day, monthly) => setDetail({
          dimension: "risk", group: "", ...(monthly ? { month: day } : { day }), title: day + " · 亏损订单",
        })} /></div>}
      {dimension === "age" && !loading && !error && !!rows?.length && (mobile && rows.every(row => Number(row.count) === 0)
        ? <H5PeriodTrendEmpty label="库龄分布">所选范围暂无在库订单</H5PeriodTrendEmpty>
        : <ReportBars permission="inventory.read" title="库龄分布" selected={ageGroup}
        control={<Segmented aria-label="库龄分布指标" value={ageMetric} onChange={setAgeMetric}
          options={[{ label: "占用金额", value: "cost" }, { label: "在库单数", value: "count" }]} />}
        rows={[...rows].sort((a, b) => parseInt(a.key, 10) - parseInt(b.key, 10)).map(row => ({
          key: row.key, label: row.name, value: Number(row[ageMetric]),
          display: ageMetric === "cost" ? formatMoney(row.cost) + " 元" : row.count + " 单",
          onOpen: can("inventory.read") ? () => {
            setAgeGroup(row.key);
            setDetail({ dimension, group: row.key, overdue: false, title: row.name + " · 在库订单" });
          } : undefined,
        }))} />)}
      {!(mobile && dimension === "ranking" && loading) && <DataTable<AnalysisRow> loadFailed={Boolean(error)} className={`analysis-records analysis-records--${dimension}${compactSummary[dimension] ? " h5-paired-records" : ""}`} columns={arrange(columns)} rows={rows ?? []} rowKey="key" loading={loading || correcting}
        onRow={dimension === "ranking" && can("report.performance.read") ? row => ({
          tabIndex: 0, style: { cursor: "pointer" }, onClick: () => openPerson(row),
          onKeyDown: event => {
            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              openPerson(row);
            }
          },
        }) : undefined}
        showH5NoColumns h5Summary={compactSummary[dimension] ?? arrange(columns).map(col => String(col.key))} resetKey={resetKey}
        controlledPaging page={page} total={total ?? 0} pageSize={pageSize} onPageChange={onPageChange}
        pagination={(total ?? 0) > Math.min(pageSize, 10) ? undefined : false}
        emptyText={error ? "报表加载失败" : <ReportEmpty range={range} message={emptyMessages[dimension] ?? "所选区间暂无记录"} compact={mobile && dimension === "age"} />} />}
    </ChartRegion>;
  return <>{profitDetail}<div hidden={Boolean(profitDetail)} aria-busy={previewing} {...(previewing ? { inert: "" } : {})}><ListPanelCard desktopLayout="report" title={inventory ? titleInTab ? "截至今天仍在库" : title + " · 截至今天仍在库" : title}
    showH5Title hideTitle={hideRepeatedTitle} help={hideRepeatedTitle ? undefined : help}
    periodControl={inventory && picker ? cloneElement(picker, { label: "入库日期", placeholder: ["入库开始日期", "入库结束日期"] }) : picker} filters={teamFilter} activeFilterCount={Number(teamId != null)}
    primaryControl={inventory ? <>{range.toolbarAction}<span>入库日期</span></> : mobile ? range.toolbarAction : undefined}
    exportAction={can(["ranking", "performance"].includes(dimension) ? "report.performance.export" : "report.export") && <ReportExportButton disabled={loading || Boolean(error) || correcting} name={`analysis/${dimension}`} filename={title} teamName={teamName} params={{ ...params, desktop_columns: true }} />}
    stats={dimension === "ranking" && (!data || loading || coverage) && !error && <StatRow items={[
      { label: "已归属订单数", icon: <IndicatorArt kind="assignedOrders" />, amount: coverage?.orders ?? null, onClick: coverage?.orders ? () => setSelection({ view: "assigned", title: "已归属订单" }) : undefined, kind: "count", hint: "同一订单按单去重" },
      { label: teamId ? "团队已归属业绩" : "已归属订单利润", icon: <IndicatorArt kind={teamId ? "teamResults" : "assignedProfit"} />, amount: coverage?.profit ?? null, kind: "money" },
      { label: "待调整单数", icon: <IndicatorArt kind="pending" />, amount: coverage?.pending ?? null, onClick: coverage?.pending ? () => setSelection({ view: "pending", title: "待调整订单" }) : undefined, kind: "count" },
      { label: "未配置单数", icon: <IndicatorArt kind="unconfigured" />, amount: coverage?.unconfigured ?? null, onClick: coverage?.unconfigured ? () => setSelection({ view: "unconfigured", title: "未配置订单" }) : undefined, kind: "count",
        hint: teamId ? "仅含已关联本团队分润人员的订单" : "含可分润但尚无分润记录的订单及分润规则未配置的订单" },
    ]} />}
    notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}>
    {dimension === "stock"
      ? <StockCostChart key={resetKey} period={params} inspect={setDetail}>{results}</StockCostChart>
      : results}
  </ListPanelCard></div>{buyerGroup && can("customer.read") && <CustomerBuyersModal key={resetKey} group={buyerGroup.group} period={buyerGroup.month ? reportMonthPeriod(buyerGroup.month, params) : params} onChanged={reload} onClose={() => setBuyerGroup(null)} />}{selection && <PerformanceOrdersModal key={resetKey} selection={selection} period={params}
    teamId={teamId} onChanged={reload} onClose={() => setSelection(null)} />}{detail && <ReportDetailModal key={resetKey} selection={detail} period={"month" in detail && detail.month ? reportMonthPeriod(detail.month, params) : "day" in detail && detail.day ? { from: detail.day, to: detail.day } : params} onChanged={reload} onClose={() => setDetail(null)} />}</>;
}
