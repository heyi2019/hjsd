import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
import { ReportDetailModal } from "../ReportDetailModal";
import { useContext, useRef, useState } from "react";
import { compareMoney } from "@/shared/lib/money";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import { OrderProfit } from "./OrderProfitReport";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import "@h5/shared/ui/H5PeriodReport.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { validMonthly } from "../reportValidation";
import { TimeOrderControl, TimeOrderIndicator } from "../../../shared/ui/TimeOrderControl";
/** MonthlyPnl：从 ReportsPage.tsx 拆出的单个报表视图。 */

import type { ColumnsType } from "antd/es/table";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { MonthlyDetailMetric, MonthlyPnlReport, MonthlyPnlRow } from "../../../shared/api/types/reporting";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "../../../shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { ReportsActiveContext, reportMonthPeriod, ReportEmpty, type ReportRange, useReport } from "../shared";
import { ReportExportButton } from "../ReportExportButton";
import { ProfitTrendChart } from "./ProfitTrendChart";

export function MonthlyPnl({ range, showPicker = true, initialMetric, onChanged }: { range: ReportRange; showPicker?: boolean; initialMetric?: "operating_profit"; onChanged?: () => void }) {
  const { can } = useSession();
  const [month, setMonth] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ month: string; selection: { title: string; metric: MonthlyDetailMetric } } | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const mobile = useH5Viewport();
  const reportActive = useContext(ReportsActiveContext);
  const { params, picker } = range;
  const { sortDesc, setSortDesc, pageSize: defaultPageSize } = useListDefaults("RPT_MONTHLY_PNL");
  const { data, loading, error, reload } = useReport<MonthlyPnlReport>(
    () => reportsApi.monthlyPnl(params),
    [params.from, params.to],
    validMonthly, true, () => peekReport("monthlyPnl", params),
  );
  const sortedRows = [...(data?.items ?? [])].sort((a, b) => (sortDesc ? -1 : 1) * (a.month.localeCompare(b.month)));
  const { arrange: arrangeMonthlyPnl } = useListViewColumns("RPT_MONTHLY_PNL");
  const detailAmount = (metric: MonthlyDetailMetric, title: string) => (value: string, row: MonthlyPnlRow) => {
    const recognized = metric === "recognized_income" || metric === "recognized_expense";
    const permission = recognized ? "cashflow.read" : "cashflow.read.studio";
    const amount = <MoneyText value={value} />;
    if (!can(permission) || (recognized && (!can("report.profit.read") || !can("cashflow.read.studio")))) return amount;
    const period = reportMonthPeriod(row.month, params);
    return <PermissionButton type="link" className="report-value-link" permission={permission} onClick={() =>
      setDetail({ month: row.month, selection: { metric, title: title + " · " + period.from + " 至 " + period.to } })}>{amount}</PermissionButton>;
  };
  const auxiliaryAmount = (value: string) => {
    const amount = <MoneyText value={value} tone="auto" />;
    return mobile && value != null && compareMoney(value, "0") === 0
      ? <span className="h5-period-zero">{amount}</span> : amount;
  };
  const orderAmount = (v: string, row: MonthlyPnlRow) => {
    const amount = auxiliaryAmount(v);
    return can("report.profit.read") && can("finance.read") && v != null
      ? <PermissionButton className="report-value-link" permission="report.profit.read" type="link"
          onClick={event => { origin.current = event.currentTarget; setMonth(row.month); }}>{amount}</PermissionButton> : amount;
  };
  const columns: ColumnsType<MonthlyPnlRow> = [
    { title: "月份", dataIndex: "month", width: 110 },
    { title: "核算收入", dataIndex: "recognized_income", align: "right", render: detailAmount("recognized_income", "核算收入") },
    { title: "核算支出", dataIndex: "recognized_expense", align: "right", render: detailAmount("recognized_expense", "核算支出") },
    { title: "当期净利润", dataIndex: "net_profit", align: "right", render: (v: string) => <MoneyText value={v} tone="auto" strong /> },
    { title: "订单收入", dataIndex: "sales_income", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "工作室收入", dataIndex: "studio_other_income", align: "right", render: detailAmount("studio_other_income", "工作室收入") },
    { title: "订单支出", dataIndex: "cost", align: "right", render: (v: string) => <MoneyText value={v} />},
    { title: "订单利润", dataIndex: "order_profit", align: "right", render: orderAmount },
    { title: "订单净利润", dataIndex: "order_net_profit", align: "right", render: auxiliaryAmount },
    { title: "工作室支出", dataIndex: "studio_expense", align: "right", render: detailAmount("studio_expense", "工作室支出") },
    { title: "工作室净收支", dataIndex: "studio_net", align: "right", render: auxiliaryAmount },
    { title: "其中：返点", dataIndex: "rebate_income", align: "right", render: (v: string) => <MoneyText value={v} />},
    {
      title: "经营利润",
      dataIndex: "operating_profit",
      align: "right",
      render: (v: string) => <MoneyText value={v} tone="auto" strong />,
    },
  ];
  const changed = () => { reload(); onChanged?.(); };
  const period = month && can("report.profit.read") && can("finance.read") ? reportMonthPeriod(month, params) : null;
  const child = period && <OrderProfit onChanged={changed} title={`订单利润 · ${period.from} 至 ${period.to}`} range={{
    params: period, picker: null, toolbarAction: <PermissionButton type="link" permission="report.pnl.read" onClick={() => {
      setMonth(null);
      focusAfterRender(origin.current);
    }}>返回月度损益</PermissionButton>,
  }} />;
  return (
    <>{child}<div hidden={Boolean(child)}><RetainedPanel viewOnly active={reportActive}><ListPanelCard desktopLayout="report" stats={<StatRow items={[
          { label: "核算收入", icon: <IndicatorArt kind="recognizedIncome" />, amount: data?.total.recognized_income ?? "-" },
          { label: "核算支出", icon: <IndicatorArt kind="recognizedExpense" />, amount: data?.total.recognized_expense ?? "-" },
          { label: "经营利润", icon: <IndicatorArt kind="operatingProfit" />, amount: data?.total.operating_profit ?? "-", tone: "auto", hint: "经营利润 = 订单利润 − 工作室净收支。工作室净收支 = 工作室支出 − 工作室收入。" },
          { label: "净利润", icon: <IndicatorArt kind="netProfit" />, amount: data?.total.net_profit ?? "-", tone: "auto", hint: "订单净利润 − 工作室净收支，订单净利润 = 订单利润 − 人员分润" },
        ]}
      />}
      title="月度经营损益"
      showH5Title
      notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
      periodControl={showPicker ? picker : null}
      primaryControl={range.toolbarAction}
      periodSuffix={<TimeOrderIndicator descending={sortDesc} />}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      exportAction={<ReportExportButton disabled={loading || Boolean(error)} name="monthly-pnl" params={{ ...params, sort_desc: sortDesc }} />}
    >

      <ChartRegion loading={loading}>
        <div hidden={!data?.items.length}><ProfitTrendChart initialMetric={initialMetric} key={JSON.stringify(params)} rows={data?.items ?? []}
          amount={(metric, label, row) => metric === "order_profit" ? orderAmount(row.order_profit, row) : row[metric] == null ? "—" : detailAmount(metric, label)(row[metric], row)} /></div>
        <DataTable<MonthlyPnlRow> loadFailed={Boolean(error)}
          rowKey="month" className="monthly-records h5-period-records"
          h5Summary={["month", "operating_profit", "order_profit", "studio_net"]}
          columns={arrangeMonthlyPnl(columns)}
          rows={sortedRows}
          loading={loading}
          resetKey={JSON.stringify([params.from, params.to, sortDesc])}
          pageSize={defaultPageSize}
          total={data?.items.length ?? 0}
          emptyText={error ? "报表数据不可用，请点击重新加载" : <ReportEmpty message="所选区间无数据" range={range} />}
        />
      </ChartRegion>
    </ListPanelCard></RetainedPanel></div>{detail && <ReportDetailModal onChanged={changed} monthlyAmount={data ? data.items.find(row => row.month === detail.month)?.[detail.selection.metric] ?? "0.00" : undefined} selection={detail.selection} period={reportMonthPeriod(detail.month, params)} onClose={() => setDetail(null)} />}</>
  );
}
