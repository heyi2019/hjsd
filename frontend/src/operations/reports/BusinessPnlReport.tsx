import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { MetricBars, MetricRing } from "../../shared/ui/MetricCharts";
import { useListDefaults } from "@/shared/lib/listColumns";
import { validTotals } from "./reportValidation";
/** BusinessPnl：从 ReportsPage.tsx 拆出的单个报表视图。 */

import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "../../shared/api/reports.api";
import type { BusinessPnlReport, BusinessPnlRow } from "../../shared/api/types/reporting";
import { BUSINESS_MODE_LABEL, BUSINESS_TYPE_LABEL, ORDER_TYPE_LABEL } from "../../shared/lib/labels";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { useSession } from "../../shared/state/session";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { ReportEmpty, type ReportRange, useReport } from "./shared";
import { ReportExportButton } from "./ReportExportButton";

export function BusinessPnl({ range, showPicker = true }: { range: ReportRange; showPicker?: boolean }) {
  const mobile = useH5Viewport();
  const { params, picker } = range;
  const { can } = useSession();
  const { data, loading, error, reload } = useReport<BusinessPnlReport>(
    () => reportsApi.businessPnl(params),
    [params.from, params.to],
    validTotals,
  );
  const { pageSize } = useListDefaults("RPT_BUSINESS_PNL");
  const { arrange: arrangeBusinessPnl } = useListViewColumns("RPT_BUSINESS_PNL");
  const columns: ColumnsType<BusinessPnlRow> = [
    {
      title: "业务模式",
      dataIndex: "business_mode",
      width: 90,
      render: (v: string | null) => v ? BUSINESS_MODE_LABEL[v] ?? v : "-",
    },
    {
      title: "业务类型",
      dataIndex: "order_type",
      width: 120,
      render: (v: string, row) => `${row.business_type ? BUSINESS_TYPE_LABEL[row.business_type] ?? row.business_type : ORDER_TYPE_LABEL[v] ?? v}（${v}）`,
    },
    { title: "已核算订单数", dataIndex: "order_count", align: "right", render: (v: number | undefined) => v ?? "—" },
    { title: "主营收入", dataIndex: "main_income", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "成本", dataIndex: "cost", align: "right", render: (v: string) => <MoneyText value={v} />},
    {
      title: "主营毛利",
      dataIndex: "main_profit",
      align: "right",
      render: (v: string) => <MoneyText value={v} tone="auto" strong />,
    },
  ];
  return (
    <ListPanelCard desktopLayout="report" stats={<StatRow illustrations={["list", "wallet", "coins", "chart"]}
        items={[
          { label: "已核算订单数", kind: "count", amount: data?.total.order_count == null ? "—" : String(data.total.order_count), hint: "按利润核算日期统计" },
          { label: "主营收入", amount: data?.total.main_income ?? "-" },
          { label: "成本合计", amount: data?.total.cost ?? "-" },
          { label: "主营利润", amount: data?.total.main_profit ?? "-", tone: "auto" },
        ]}
      />}
      title="业务级损益"
      headingLevel={3}
      showH5Title
      notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
      primaryControl={showPicker && picker}
      exportAction={can("report.export") && <ReportExportButton name="business-pnl" params={params} />}
    >

      {!mobile && data?.items.length ? <div className="desktop-visuals">
        <MetricRing title="订单分布" items={data.items.map(row => ({
          label: [BUSINESS_MODE_LABEL[row.business_mode ?? ""], ORDER_TYPE_LABEL[row.order_type] ?? row.order_type].filter(Boolean).join(" · "),
          value: row.order_count ?? 0,
        }))} />
        <MetricBars title="主营收入与成本" items={data.items.flatMap(row => {
          const name = ORDER_TYPE_LABEL[row.order_type] ?? row.order_type;
          return [{ label: name + "收入", value: row.main_income }, { label: name + "成本", value: row.cost }];
        })} />
      </div> : null}
      <DataTable<BusinessPnlRow>
        className="business-pnl-records"
        h5Summary={["business_mode", "order_type", "main_profit", "order_count", "main_income", "cost"]}
        columns={arrangeBusinessPnl(columns)}
        rows={data?.items ?? []}
        loading={loading}
        resetKey={JSON.stringify([params.from, params.to])}
        page={1}
        pageSize={pageSize}
        total={data?.items.length ?? 0}
        emptyText={error ? "报表数据不可用，请点击重新加载" : <ReportEmpty message="所选区间无业务数据" range={range} />}
        onPageChange={() => undefined}
      />
    </ListPanelCard>
  );
}
