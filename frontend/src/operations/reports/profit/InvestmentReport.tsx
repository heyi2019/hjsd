import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "@h5/shared/ui/H5PeriodReport.css";
import { InvestmentChart } from "./InvestmentChart";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ReportDetailModal } from "../ReportDetailModal";
import { MonthlyPnl } from "./MonthlyPnlReport";
import { useRef, useState, type ReactNode } from "react";
import type { ColumnsType } from "antd/es/table";
import { StudioQuickRegister } from "@/finance/studio/StudioQuickRegister";
import { reportsApi } from "@/shared/api/reports.api";
import type { InvestmentRow } from "@/shared/api/types/reporting";
import { useListDefaults, useListViewColumns } from "@/shared/lib/listColumns";
import { useSession } from "@/shared/state/session";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "@/shared/ui";
import { ListCard } from "@/shared/ui/ListCard";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { TimeOrderControl, TimeOrderIndicator } from "@/shared/ui/TimeOrderControl";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { reportMonthPeriod, ReportEmpty, type ReportRange, useReport } from "../shared";

export default function InvestmentReport({ range }: { range: ReportRange }) {
  const { can } = useSession();
  const [capital, setCapital] = useState<"投资款" | "利润提取" | null>(null);
  const actions = <>
    <ListActionButton permission="studio.invest" onClick={() => setCapital("投资款")}>注资</ListActionButton>
    <ListActionButton permission="studio.withdraw" onClick={() => setCapital("利润提取")}>提取利润</ListActionButton>
  </>;
  const [revision, setRevision] = useState(0);
  return <div className="ui-stack">
    {can("investment.read")
      ? <InvestmentSummary range={range} actions={actions} revision={revision} />
      : <ListCard title="投资与收益" extra={actions} />}
    {capital && can(capital === "投资款" ? "studio.invest" : "studio.withdraw") &&
      <StudioQuickRegister capital={capital} onClose={() => setCapital(null)} onCreated={() => setRevision(value => value + 1)} />}
  </div>;
}

function InvestmentSummary({ range, actions, revision }: { range: ReportRange; actions: ReactNode; revision: number }) {
  const mobile = useH5Viewport();
  const { params } = range;
  const { data, loading, error, reload } = useReport(() => reportsApi.investment(params),
    [params.from, params.to, revision], value => Array.isArray(value.items) && Boolean(value.total));
  const { sortDesc, setSortDesc, pageSize } = useListDefaults("RPT_INVESTMENT");
  const { arrange } = useListViewColumns("RPT_INVESTMENT");
  const { can } = useSession();
  const origin = useRef<HTMLElement | null>(null);
  type Field = "investment" | "operating_profit" | "withdrawal";
  const [detail, setDetail] = useState<{ month: string; field: Field } | null>(null);
  const money = (field: Field) => (value: string, row: InvestmentRow) => {
    const permission = field === "operating_profit" ? "report.pnl.read" : "cashflow.read.studio";
    const cashflowZero = field !== "operating_profit" && Number(value) === 0;
    const amount = <MoneyText value={value} tone={field === "operating_profit" ? "auto" : "plain"} />;
    if (mobile && cashflowZero) return <span className="h5-period-zero">{amount}</span>;
    if (cashflowZero || !can(permission) || (field === "operating_profit" && !can("finance.read"))) return amount;
    return <PermissionButton className="report-value-link" type="link" permission={permission} onClick={event => { origin.current = event.currentTarget; setDetail({ month: row.month, field }); }}>{amount}</PermissionButton>;
  };
  const columns: ColumnsType<InvestmentRow> = [
    { title: "月份", dataIndex: "month" },
    { title: "投资款", dataIndex: "investment", align: "right", render: money("investment") },
    { title: "经营利润", dataIndex: "operating_profit", align: "right", render: money("operating_profit") },
    { title: "利润提取", dataIndex: "withdrawal", align: "right", render: money("withdrawal") },
  ];
  const rows = data?.items ?? [];
  const period = detail ? reportMonthPeriod(detail.month, params) : params;
  const child = detail?.field === "operating_profit" && can("report.pnl.read") && can("finance.read") && <MonthlyPnl onChanged={reload} range={{ params: period, picker: null, toolbarAction: <>
    <PermissionButton permission="investment.read" type="link" onClick={() => {
      setDetail(null);
      focusAfterRender(origin.current);
    }}>返回投资与收益</PermissionButton>
    <span>{period.from} 至 {period.to}</span>
  </> }} />;
  return (
    <div className="ui-stack">
      {child}<div hidden={Boolean(child)} className={child ? undefined : "ui-stack investment-report-stack"}><ListPanelCard desktopLayout="report" className="investment-report" title="月度投资与收益" showH5Title h5ToolbarAboveTitle periodControl={range.picker}
        periodSuffix={<TimeOrderIndicator descending={sortDesc} />}
        sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
        notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
        createAction={actions}
        stats={<StatRow items={[
          { label: "投资款", amount: data?.total.investment ?? "-" },
          { label: "经营利润", amount: data?.total.operating_profit ?? "-", tone: "auto" },
          { label: "净利润", amount: data?.total.net_profit ?? "-", tone: "auto" },
          { label: "利润提取", amount: data?.total.withdrawal ?? "-" },
        ]} />}>
        <ChartRegion loading={loading}>
          {data && !error && <InvestmentChart key={JSON.stringify(params)} rows={rows} compactEmpty={mobile}
            inspect={can("cashflow.read.studio") ? (month, field) => setDetail({ month, field }) : undefined} />}
          <DataTable<InvestmentRow> className={mobile ? "h5-period-records" : undefined} columns={arrange(columns)} rows={sortDesc ? [...rows].reverse() : rows}
            rowKey="month" loading={loading} loadFailed={Boolean(error)} total={rows.length} pageSize={pageSize}
            resetKey={JSON.stringify([params.from, params.to, sortDesc])}
            h5Summary={["month", "operating_profit", "investment", "withdrawal"]}
            emptyText={<ReportEmpty message="所选区间无数据" range={range} />} />
        </ChartRegion>
      </ListPanelCard></div>
      {detail && detail.field !== "operating_profit" && <ReportDetailModal selection={{ direction: detail.field === "investment" ? "IN" : "OUT", title: (detail.field === "investment" ? "投资款" : "利润提取") + " · " + period.from + " 至 " + period.to }} period={period} monthlyAmount={rows.find(row => row.month === detail.month)?.[detail.field]} onClose={() => setDetail(null)} onChanged={reload} />}
    </div>
  );
}
