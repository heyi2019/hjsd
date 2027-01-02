import { reportDetailIcons } from "../reportDetailIcons";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
import "@h5/shared/ui/H5PeriodReport.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AnalysisTitle, H5RecognizedProfitLabel } from "@h5/operations/reports/H5AnalysisDetail";
import { H5ReportHint } from "@h5/operations/reports/H5ReportHint";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import type { FilterFocusTarget } from "@/shared/ui/filters/ListFilterResetButton";
import { columnKey, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { validDaily } from "../reportValidation";
/** 每日经营和选定日期的人员分润排行。 */
import type { ColumnsType } from "antd/es/table";
import { OrderProfit } from "../profit/OrderProfitReport";
import { ReportExportButton } from "../ReportExportButton";
import { useRef, useState, type ReactNode } from "react";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { DailyPnlRow } from "../../../shared/api/types/reporting";
import { useSession } from "../../../shared/state/session";
import { DataTable, ErrorBanner, HelpHint, MoneyText } from "../../../shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { ReportEmpty, type ReportRange, useReport } from "../shared";
import { DailyTrendChart, useDailyTrend } from "./DailyTrendChart";

export function DailyPnl({ range, teamId, teamName, teamFilter, teamFocus, onClearTeam, onSelectDay }: { range: ReportRange; teamId: number | null; teamName?: string; teamFilter: ReactNode; teamFocus?: FilterFocusTarget; onClearTeam?: () => void; onSelectDay?: (day: string) => void }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const { arrange, view } = useListViewColumns("RPT_DAILY_PNL");
  const [anchor, setAnchor] = useState<string>();
  const trend = useDailyTrend(teamId, anchor, range.params);
  const detailParams = { ...range.params, ...(teamId != null ? { team_id: teamId } : {}) };
  const details = useReport<{ items: DailyPnlRow[] }>(
    () => reportsApi.dailyPnl(detailParams), [range.params.from, range.params.to, teamId],
    validDaily, !trend.sharedPeriod, () => peekReport("dailyPnl", detailParams),
  );
  const { data, loading, error } = trend.sharedPeriod ? trend : details;
  const reload = details.reload;
  const [trendDay, setTrendDay] = useState<string | null>(null);
  const trendRow = trendDay ? trend.byDay.get(trendDay) : undefined;
  const sameFailure = error && trend.error && error.code === trend.error.code && error.message === trend.error.message;
  const { from, to } = range.params;
  const rows = trend.sharedPeriod && from && to
    ? data?.items.filter(row => row.date >= from && row.date <= to) ?? []
    : data?.items ?? [];
  const detailOrigin = useRef<HTMLElement | null>(null);
  const [detailDay, setDetailDay] = useState<string | null>(null);
  // 排行页也能切换期间和团队。渲染子报表前清除旧范围的下钻，保留趋势窗口。
  const scope = JSON.stringify([range.params.from, range.params.to, teamId]);
  const [detailScope, setDetailScope] = useState(scope);
  if (detailScope !== scope) {
    setDetailScope(scope);
    setDetailDay(null);
    setTrendDay(null);
  }
  const canInspect = can("report.profit.read") && can("finance.read");
  const inspect = (row: DailyPnlRow, content: ReactNode) => canInspect && row.recognized_order_count > 0
    ? <PermissionButton permission="report.profit.read" type="link" onClick={event => { detailOrigin.current = event.currentTarget; setDetailDay(row.date); }}>{content}</PermissionButton> : content;
  const orderCount = (value: number | null | undefined) =>
    mobile && value === 0 ? <span className="h5-period-zero">{value}</span> : value ?? "—";
  const columns: ColumnsType<DailyPnlRow> = [
    { title: "日期", dataIndex: "date", render: (value: string) => !onSelectDay ? value : <PermissionButton permission="report.read" type="link" onClick={() => onSelectDay(value)}>{value}</PermissionButton> },
    { title: "入库订单", dataIndex: "inbound_order_count", align: "right", render: orderCount },
    { title: "入库资金占用", dataIndex: "inbound_occupied", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "出库订单", dataIndex: "outbound_order_count", align: "right", render: orderCount },
    { title: "已核算订单数", dataIndex: "recognized_order_count", align: "right", render: (value, row) => inspect(row, value) },
    { title: "已核算订单利润", dataIndex: "outbound_profit", align: "right", render: (value, row) => inspect(row, <MoneyText value={value} tone="auto" />) },
    { title: "订单净利润", dataIndex: "order_net_profit", align: "right", render: value => <MoneyText value={value} tone="auto" /> },
    { title: "工作室净收支", dataIndex: "studio_net", align: "right", render: value => <MoneyText value={value} /> },
    ...(can("customer.read") ? [
      { title: "新增客户数", dataIndex: "new_customer_count", align: "right" as const, render: (value: number | null | undefined) => value ?? "—" },
      { title: "新增需求数", dataIndex: "new_lead_count", align: "right" as const, render: (value: number | null | undefined) => value ?? "—" },
    ] : []),
    { title: "核算收入", dataIndex: "recognized_income", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "核算支出", dataIndex: "recognized_expense", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "经营利润", dataIndex: "operating_profit", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "净利润", dataIndex: "net_profit", align: "right", render: (value: string) => <MoneyText value={value} tone="auto" /> },
  ];
  const arrangedColumns = arrange(columns);
  const detailTitle = teamName ? `每日经营明细 · ${teamName}` : "每日经营明细";
  const teamRule = teamId != null ? "按入库操作人当前所属团队统计；未关联订单的独立收支不计入。" : "";
  const child = detailDay && canInspect && <OrderProfit onChanged={() => { reload(); trend.reload(); }} title={`已核算订单 · ${detailDay}`} teamId={teamId} teamName={teamName} range={{
    params: { from: detailDay, to: detailDay }, picker: null, toolbarAction: <PermissionButton permission="report.read" type="link" onClick={() => {
      setDetailDay(null);
      if (!trendDay) focusAfterRender(detailOrigin.current);
    }}>{trendDay ? "返回当日明细" : "返回每日明细"}</PermissionButton>,
  }} />;
  return <>{child}<div hidden={Boolean(child)}><ListPanelCard desktopLayout="report" className="daily-report" title="每日经营" periodControl={range.picker} primaryControl={range.toolbarAction} exportAction={<ReportExportButton disabled={loading || Boolean(error)} name="daily-pnl" filename="每日经营" teamName={teamName} params={{ ...range.params, team_id: teamId ?? undefined }} />} filters={teamFilter} activeFilterCount={Number(teamId != null)}
    notices={sameFailure ? (
      <ErrorBanner error={error} retryText="重新加载明细和趋势" onRetry={() => { reload(); trend.reload(); }}
        retrying={loading || trend.loading} />
    ) : <>
      <ErrorBanner error={error} retryText="重新加载明细" onRetry={reload} retrying={loading} />
      <ErrorBanner error={trend.error} retryText="重新加载趋势" onRetry={trend.reload} retrying={trend.loading} />
    </>}>
    <DailyTrendChart periodEnd={range.params.to} trend={trend} changeEnd={setAnchor} inspect={setTrendDay} />
    <section className="daily-report__details" aria-label="每日经营明细">
      <h3><HelpHint label="每日经营明细" text="明细">
        {mobile ? <H5ReportHint kind="daily" teamRule={teamRule} /> : <>
          入库资金占用为当日入库且当前在库订单的累计支出减收入，不含押金收支。出库订单按实际出库日统计，已核算订单按利润核算日统计，未结束的分期暂不计入。新增客户和需求按创建日期统计。经营利润 = 订单利润 − 工作室净收支。工作室净收支 = 工作室支出 − 工作室收入。净利润 = 订单净利润 − 工作室净收支，订单净利润 = 订单利润 − 人员分润。点击日期查看当天分润排行榜。{teamRule}
        </>}
      </HelpHint></h3>
      <DataTable<DailyPnlRow> loadFailed={Boolean(error)} className="daily-records h5-period-records" columns={arrangedColumns} rows={rows} loading={loading} rowKey="date"
        h5Summary={["date", "outbound_profit", "inbound_order_count", "outbound_order_count"]}
        pageSize={view?.page_size ?? 10} resetKey={scope}
        emptyText={error ? "每日经营数据不可用，请重新加载" : <ReportEmpty message="所选区间无经营数据" range={range}
          teamFocus={teamFocus} clearTeam={teamId != null ? onClearTeam : undefined} />} />
    </section>
  </ListPanelCard></div>{trendDay && <BusinessActionModal open={!child}
    wrapClassName={mobile ? "h5-analysis-detail h5-analysis-detail--daily" : undefined}
    desktopPresentation={{ icon: reportDetailIcons.daily }}
    title={mobile ? <H5AnalysisTitle kind="daily" period={trendDay} title={detailTitle} /> : trendDay + " · " + detailTitle}
    onCancel={() => { setTrendDay(null); detailOrigin.current = null; }} afterOpenChange={open => {
      if (open && detailOrigin.current?.isConnected) detailOrigin.current.focus();
    }} footer={null} width={900}>
    <DataTable<DailyPnlRow> rowKey="date" rows={trendRow ? [trendRow] : []}
      columns={arrangedColumns.map(column => {
        if (!("dataIndex" in column)) return column;
        if (column.dataIndex === "date") return { ...column, render: undefined, hidden: mobile || column.hidden };
        if (mobile && column.dataIndex === "outbound_profit" && typeof column.title === "string") {
          return { ...column, title: <H5RecognizedProfitLabel>{column.title}</H5RecognizedProfitLabel> };
        }
        return column;
      })}
      h5Summary={columns.map(columnKey)}
      pagination={false} emptyText="当日无经营记录" />
  </BusinessActionModal>}</>;
}
