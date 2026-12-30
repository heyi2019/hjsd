import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { focusAfterRender } from "@/shared/lib/focusAfterRender";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { useRef, useState } from "react";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { OrderProfit } from "./OrderProfitReport";
import { BusinessCharts } from "./BusinessCharts";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { validTotals } from "../reportValidation";
/** BusinessPnl：从 ReportsPage.tsx 拆出的单个报表视图。 */

import type { ColumnsType } from "antd/es/table";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { BusinessPnlReport, BusinessPnlRow } from "../../../shared/api/types/reporting";
import { BUSINESS_MODE_LABEL, BUSINESS_TYPE_LABEL, ORDER_TYPE_LABEL } from "../../../shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useSession } from "../../../shared/state/session";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "../../../shared/ui";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { ReportEmpty, type ReportRange, useReport } from "../shared";
import { ReportExportButton } from "../ReportExportButton";

export function BusinessPnl({ range, showPicker = true }: { range: ReportRange; showPicker?: boolean }) {
  const mobile = useH5Viewport();
  const { params, picker } = range;
  const { can } = useSession();
  const { data, loading, error, reload } = useReport<BusinessPnlReport>(
    () => reportsApi.businessPnl(params),
    [params.from, params.to],
    validTotals, true, () => peekReport("businessPnl", params),
  );
  const { pageSize: defaultSize } = useListDefaults("RPT_BUSINESS_PNL");
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([params.from, params.to]), defaultSize);
  const correcting = usePageCorrection(page, pageSize, data?.items.length, next => onPageChange(next, pageSize), { includeMobile: true });
  const { arrange: arrangeBusinessPnl } = useListViewColumns("RPT_BUSINESS_PNL");
  const [orderType, setOrderType] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const origin = useRef<HTMLElement | null>(null);
  const inspect = (key: string, target: HTMLElement) => {
    origin.current = target;
    setSelected(key);
    setOrderType(key);
  };
  const canInspect = can("report.profit.read") && can("finance.read");
  const drill = (row: BusinessPnlRow, value: React.ReactNode) => canInspect && row.order_count
    ? <PermissionButton permission="report.profit.read" type="link" className="report-value-link" onClick={event => inspect(row.order_type, event.currentTarget)}>{value}</PermissionButton> : value;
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
    { title: "已核算订单数", dataIndex: "order_count", align: "right", render: (v: number | undefined, row) => drill(row, v ?? "—") },
    { title: "订单收入", dataIndex: "main_income", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "订单支出", dataIndex: "cost", align: "right", render: (v: string) => <MoneyText value={v} />},
    {
      title: "订单利润",
      dataIndex: "main_profit",
      align: "right",
      render: (v: string, row) => drill(row, <MoneyText value={v} tone="auto" strong />),
    },
  ];
  const detail = orderType && canInspect && <OrderProfit isolatePeriod onChanged={reload} orderType={orderType} title={`订单利润 · ${ORDER_TYPE_LABEL[orderType] ?? orderType}`}
    range={{ ...range, toolbarAction: <PermissionButton permission="report.profit.read" type="link" onClick={() => {
      setOrderType(null);
      focusAfterRender(origin.current);
    }}>返回业务级损益</PermissionButton> }} />;
  return (
    <>{detail}<div hidden={Boolean(detail)}><ListPanelCard desktopLayout="report" stats={<StatRow items={[
          { label: "已核算订单数", icon: <IndicatorArt kind="recognizedOrders" />, kind: "count", amount: data?.total.order_count == null ? "—" : String(data.total.order_count), hint: "按利润核算日期统计" },
          { label: "订单收入", icon: <IndicatorArt kind="orderIncome" />, amount: data?.total.main_income ?? "-" },
          { label: "订单支出", icon: <IndicatorArt kind="orderExpense" />, amount: data?.total.cost ?? "-" },
          { label: "订单利润", icon: <IndicatorArt kind="orderProfit" />, amount: data?.total.main_profit ?? "-", tone: "auto" },
        ]}
      />}
      title="业务级损益"
      headingLevel={3}
      showH5Title
      notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
      periodControl={showPicker ? picker : null}
      exportAction={can("report.export") && <ReportExportButton disabled={loading || Boolean(error)} name="business-pnl" params={params} />}
    >

      <ChartRegion loading={loading}>
        {data && <BusinessCharts report={data} selected={selected} open={canInspect ? inspect : undefined} />}
        <DataTable<BusinessPnlRow> loadFailed={Boolean(error)}
          className="business-pnl-records"
          h5Summary={["business_mode", "order_type", "main_profit", "order_count", "main_income", "cost"]}
          columns={arrangeBusinessPnl(columns)}
          rows={data?.items.slice((page - 1) * pageSize, page * pageSize) ?? []}
          loading={loading || correcting}
          controlledPaging page={page} onPageChange={onPageChange}
          pageSize={pageSize}
          total={data?.items.length ?? 0}
          emptyText={error ? "报表数据不可用，请点击重新加载" : <ReportEmpty message="所选区间无业务数据" range={range} compact={mobile} />}
        />
      </ChartRegion>
    </ListPanelCard></div></>
  );
}
