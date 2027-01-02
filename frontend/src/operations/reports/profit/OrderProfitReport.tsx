import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import dayjs from "dayjs";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useListDefaults } from "@/shared/lib/lists/listColumns";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { validOrderProfit } from "../reportValidation";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useRef, useState } from "react";
import { TimeOrderControl, TimeOrderIndicator } from "../../../shared/ui/TimeOrderControl";
/** OrderProfit：从 ReportsPage.tsx 拆出的单个报表视图。 */

import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useSession } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { OrderProfitReport, OrderProfitRow } from "../../../shared/api/types/reporting";
import { ORDER_TYPE_LABEL } from "../../../shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { DataTable, ErrorBanner, MoneyText, StatRow, StatusTag } from "../../../shared/ui";
import { MonthlyAmountTrend } from "../charts/MonthlyAmountTrend";
import { reportMonthPeriod, ReportEmpty, type ReportRange, useReport } from "../shared";
import { ReportExportButton } from "../ReportExportButton";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";

export function OrderProfit(props: OrderProfitProps) {
  // 主报表换期只重置分页。独立下钻的本地日期和月份选择随来源重新初始化。
  const sourcePeriod = props.isolatePeriod || props.game || props.channel ? props.range.params : undefined;
  return <OrderProfitList key={JSON.stringify([props.game, props.channel, sourcePeriod])} {...props} />;
}

type OrderProfitProps = { isolatePeriod?: boolean; range: ReportRange; teamId?: number | null; teamName?: string; orderType?: string; game?: string; channel?: string; title?: string; filterLabel?: string; onChanged?: () => void };

function OrderProfitList({ range, teamId, teamName, orderType, game, channel, title, filterLabel, onChanged, isolatePeriod, monthly, initialSort }: OrderProfitProps & { monthly?: boolean; initialSort?: boolean }) {
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [localPeriod, setLocalPeriod] = useState(range.params);
  const period = isolatePeriod ? localPeriod : range.params;
  const picker = isolatePeriod ? <BusinessPeriodPicker showPresetsOutsideFilter label="报表日期区间"
    value={period.from && period.to ? [dayjs(period.from), dayjs(period.to)] : null}
    onChange={value => setLocalPeriod(value ? { from: value[0].format("YYYY-MM-DD"), to: value[1].format("YYYY-MM-DD") } : {})} /> : range.picker;
  const effectiveRange = isolatePeriod ? { ...range, params: period, showAll: () => setLocalPeriod({}) } : range;
  const [draft, setDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [month, setMonth] = useState("");
  const params = { ...period, ...(keyword ? { keyword } : {}), ...(game ? { game } : {}), ...(channel ? { channel } : {}), ...(orderType ? { order_type: orderType } : {}), ...(teamId != null ? { team_id: teamId } : {}) };
  const { sortDesc: defaultSort, pageSize: defaultPageSize } = useListDefaults("RPT_ORDER_PROFIT");
  const [manualSort, setSortDesc] = useState<boolean>();
  const sortDesc = manualSort ?? initialSort ?? defaultSort;
  const dialog = useRef<OrderDetailHandle>(null);
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([params.from, params.to, teamId, orderType, game, channel, keyword, sortDesc]), defaultPageSize);
  const query = { ...params, limit: pageSize, offset: (page - 1) * pageSize, sort_desc: sortDesc };
  const { data, loading, error, reload } = useReport<OrderProfitReport>(
    () => reportsApi.orderProfit(query),
    [params.from, params.to, teamId, orderType, game, channel, keyword, page, pageSize, sortDesc],
    validOrderProfit, true, () => peekReport("orderProfit", query),
  );
  const count = data?.count ?? data?.items.length ?? 0;
  const correctingPage = usePageCorrection(page, pageSize, data ? count : undefined,
    next => onPageChange(next, pageSize), { includeMobile: true });
  const { arrange: arrangeOrderProfit, isVisible } = useListViewColumns("RPT_ORDER_PROFIT");
  const columns: ColumnsType<OrderProfitRow> = [
    { title: "订单号", dataIndex: "order_no", width: 160, render: (value: string, row) => can("order.read") ? <PermissionButton permission="order.read" type="link" onClick={() => dialog.current?.open(row.order_id,
      isVisible("trade_date") && row.sale_date ? { number: value, accountingDate: row.sale_date } : undefined,
    )}>{value}</PermissionButton> : value },
    { title: "业务类型", dataIndex: "order_type", width: 90, render: (v: string) => ORDER_TYPE_LABEL[v] ?? v },
    { title: "核算日期", key: "trade_date", dataIndex: "sale_date", width: 110 },
    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <StatusTag status={v} /> },
    { title: "收入", dataIndex: "income", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "订单支出", dataIndex: "cost", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "其中：返点", dataIndex: "rebate", align: "right", render: (v: string) => <MoneyText value={v} />},
    {
      title: "订单利润",
      dataIndex: "net_profit",
      align: "right",
      render: (v: string) => <MoneyText value={v} tone="auto" strong />,
    },
    { title: "人员分润", dataIndex: "personnel_cost", align: "right", render: (v?: string) => v == null ? "—" : <MoneyText value={v} /> },
    { title: "每单净利润", dataIndex: "order_net_profit", align: "right", render: (v?: string) => v == null ? "—" : <MoneyText value={v} tone="auto" strong /> },
  ];
  return (
    <><div hidden={!!month}><ListPanelCard desktopLayout="report" stats={<StatRow items={[
          { label: "收入", icon: <IndicatorArt kind="orderIncome" />, amount: data?.total.income ?? "-" },
          { label: "订单支出", icon: <IndicatorArt kind="orderExpense" />, amount: data?.total.cost ?? "-" },
          { label: "返点（其中项）", icon: <IndicatorArt kind="rebate" />, amount: data?.total.rebate ?? "-" },
          { label: "订单利润", icon: <IndicatorArt kind="orderProfit" />, amount: data?.total.net_profit ?? "-", tone: "auto" },
        ]}
      />} title={title ?? "订单利润明细"} periodControl={picker}
      primaryControl={mobile ? <>{title && <strong>{title}</strong>}{range.toolbarAction}
        {keyword && <span className="muted h5-order-profit-keyword">订单号 {keyword}</span>}</> : range.toolbarAction}
      periodSuffix={<TimeOrderIndicator descending={sortDesc} />}
      searchControl={<SearchInput aria-label="订单号搜索" placeholder={mobile ? "搜索订单号" : "输入完整或部分订单号"} maxLength={64} value={draft}
        onSearch={value => setKeyword(value.trim())} onChange={event => {
          setDraft(event.target.value);
          if (!event.target.value.trim()) setKeyword("");
        }} />} activeFilterCount={Number(Boolean(keyword))}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      exportAction={<ReportExportButton disabled={loading || Boolean(error) || draft.trim() !== keyword || correctingPage} name="order-profit" teamName={teamName} filterLabel={filterLabel} params={{ ...params, sort_desc: sortDesc }} />}
      notices={<>
        {draft.trim() !== keyword && <div role="status" className="muted">
          新订单号尚未查询，明细和合计仍按原条件显示。
          <ListFilterResetButton compact label="恢复订单号" onReset={() => setDraft(keyword)} />
        </div>}
        <ErrorBanner error={error} onRetry={reload} retrying={loading} />
      </>}
    >

      {!monthly && (game || channel) && !keyword && <ChartRegion loading={loading} height={72}>
        <div hidden={!data || !!error}>
        <MonthlyAmountTrend title="月度订单利润走势" months={data?.months ?? []} inspect={setMonth} />
        </div>
      </ChartRegion>}
      <OrderDetailLauncher ref={dialog} onChanged={() => { reload(); onChanged?.(); }} />
      <DataTable<OrderProfitRow> loadFailed={Boolean(error)}
        className="order-profit-records"
        h5Summary={["order_no", "order_net_profit", "net_profit", "trade_date", "status"]}
         columns={arrangeOrderProfit(columns)}
         rows={data?.items ?? []}
         loading={loading || correctingPage}
         controlledPaging
         page={page}
         pageSize={pageSize}
         total={count}
         emptyText={error ? "报表数据不可用，请点击重新加载" : keyword ? <div>当前条件下没有匹配的订单号<div><ListFilterResetButton label="清除订单号" onReset={() => { setDraft(""); setKeyword(""); }} /></div></div> : <ReportEmpty message="所选区间无订单" range={effectiveRange} />}
         onPageChange={onPageChange}
      />
    </ListPanelCard></div>
    {month && <OrderProfitList monthly initialSort={sortDesc} range={{ params: reportMonthPeriod(month, period), picker: null,
      toolbarAction: <PermissionButton type="link" permission="report.read" onClick={() => setMonth("")}>返回期间明细</PermissionButton> }}
      title={title + " · " + month} filterLabel={filterLabel} teamId={teamId} teamName={teamName} orderType={orderType}
      game={game} channel={channel} onChanged={() => { reload(); onChanged?.(); }} />}</>
  );
}
