import { useState } from "react";
import type { ColumnsType } from "antd/es/table";
import { StudioQuickRegister } from "@/finance/studio/StudioQuickRegister";
import { reportsApi } from "@/shared/api/reports.api";
import type { InvestmentRow } from "@/shared/api/types/reporting";
import { useListDefaults, useListViewColumns } from "@/shared/lib/listColumns";
import { useSession } from "@/shared/state/session";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "@/shared/ui";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { TimeOrderControl } from "@/shared/ui/TimeOrderControl";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ReportEmpty, type ReportRange, useReport } from "../shared";

export default function InvestmentReport({ range }: { range: ReportRange }) {
  const { can } = useSession();
  const [capital, setCapital] = useState<"投资款" | "利润提取" | null>(null);
  const { params } = range;
  const { data, loading, error, reload } = useReport(() => reportsApi.investment(params),
    [params.from, params.to], value => Array.isArray(value.items) && Boolean(value.total));
  const { sortDesc, setSortDesc, pageSize } = useListDefaults("RPT_INVESTMENT");
  const { arrange } = useListViewColumns("RPT_INVESTMENT");
  const money = (value: string) => <MoneyText value={value} />;
  const columns: ColumnsType<InvestmentRow> = [
    { title: "月份", dataIndex: "month" },
    { title: "投资款", dataIndex: "investment", align: "right", render: money },
    { title: "经营利润", dataIndex: "operating_profit", align: "right", render: (v: string) => <MoneyText value={v} tone="auto" /> },
    { title: "利润提取", dataIndex: "withdrawal", align: "right", render: money },
  ];
  const rows = data?.items ?? [];
  return (
    <div className="ui-stack">
      <ListPanelCard desktopLayout="report" title="月度投资与收益" showH5Title periodControl={range.picker}
        sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
        notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
        createAction={can("studio.create") && <>
          {can("studio.invest") && <ListActionButton permission="studio.invest" onClick={() => setCapital("投资款")}>注资</ListActionButton>}
          {can("studio.withdraw") && <ListActionButton permission="studio.withdraw" onClick={() => setCapital("利润提取")}>提取利润</ListActionButton>}
        </>}
        stats={<StatRow items={[
          { label: "区间投资款", amount: data?.total.investment ?? "-" },
          { label: "区间经营利润", amount: data?.total.operating_profit ?? "-", tone: "auto" },
          { label: "区间利润提取", amount: data?.total.withdrawal ?? "-" },
        ]} />}>
        <DataTable<InvestmentRow> columns={arrange(columns)} rows={sortDesc ? [...rows].reverse() : rows}
          rowKey="month" loading={loading} loadFailed={Boolean(error)} total={rows.length} pageSize={pageSize}
          resetKey={JSON.stringify([params.from, params.to, sortDesc])}
          h5Summary={["month", "investment", "operating_profit", "withdrawal"]}
          emptyText={<ReportEmpty message="所选区间无数据" range={range} />} />
        {capital && <StudioQuickRegister capital={capital} onClose={() => setCapital(null)} onCreated={reload} />}
      </ListPanelCard>
    </div>
  );
}
