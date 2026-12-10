/** 每日经营和选定日期的人员分润排行。 */
import { Button } from "antd";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "../../shared/api/reports.api";
import type { DailyPnlRow } from "../../shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { ReportEmpty, type ReportRange, useReport } from "./shared";

export function DailyPnl({ range, teamId, onSelectDay }: { range: ReportRange; teamId: number | null; onSelectDay: (day: string) => void }) {
  const { data, loading, error, reload } = useReport<{ items: DailyPnlRow[] }>(
    () => reportsApi.dailyPnl({ ...range.params, ...(teamId != null ? { team_id: teamId } : {}) }), [range.params.from, range.params.to, teamId],
  );
  const rows = data?.items ?? [];
  const columns: ColumnsType<DailyPnlRow> = [
    { title: "日期", dataIndex: "date", render: (value: string) => <Button type="link" onClick={() => onSelectDay(value)}>{value}</Button> },
    { title: "订单数", dataIndex: "order_count", align: "right" },
    { title: "已核算订单数", dataIndex: "recognized_order_count", align: "right" },
    { title: "核算收入", dataIndex: "recognized_income", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "核算支出", dataIndex: "recognized_expense", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "净利润", dataIndex: "net_profit", align: "right", render: (value: string) => <MoneyText value={value} tone="auto" /> },
  ];
  return <ListPanelCard title="每日经营" primaryControl={range.picker}
    notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}>
    <h3>每日经营明细</h3>
    <p className="muted">订单数按订单日期统计；利润及已核算订单数按利润核算日期统计。点击日期查看当天分润排行榜。</p>
    {teamId != null ? <p className="muted">按订单负责人当前所属团队统计；未关联订单的独立收支不计入。</p> : null}
    <DataTable<DailyPnlRow> columns={columns} rows={rows} loading={loading} rowKey="date"
      h5Summary={["date", "order_count", "recognized_order_count", "net_profit"]}
      page={1} pageSize={10} total={rows.length} resetKey={JSON.stringify(range.params)} onPageChange={() => undefined}
      emptyText={error ? "每日经营数据不可用，请重新加载" : <ReportEmpty message="所选区间无经营数据" range={range} />} />
  </ListPanelCard>;
}
