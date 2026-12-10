/** 每日经营和选定日期的人员分润排行。 */
import { Button } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { reportsApi } from "../../shared/api/reports.api";
import type { DailyPnlRow } from "../../shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { ReportEmpty, type ReportRange, useReport } from "./shared";

export function DailyPnl({ range, teamId, teamFilter, onSelectDay }: { range: ReportRange; teamId: number | null; teamFilter: ReactNode; onSelectDay: (day: string) => void }) {
  const { data, loading, error, reload } = useReport<{ items: DailyPnlRow[] }>(
    () => reportsApi.dailyPnl({ ...range.params, ...(teamId != null ? { team_id: teamId } : {}) }), [range.params.from, range.params.to, teamId],
  );
  const rows = data?.items ?? [];
  const columns: ColumnsType<DailyPnlRow> = [
    { title: "日期", dataIndex: "date", render: (value: string) => <Button type="link" onClick={() => onSelectDay(value)}>{value}</Button> },
    { title: "入库订单", dataIndex: "inbound_order_count", align: "right" },
    { title: "入库资金占用", dataIndex: "inbound_occupied", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "出库订单", dataIndex: "outbound_order_count", align: "right" },
    { title: "出库利润", dataIndex: "outbound_profit", align: "right", render: (value: string) => <MoneyText value={value} tone="auto" /> },
    { title: "核算收入", dataIndex: "recognized_income", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "核算支出", dataIndex: "recognized_expense", align: "right", render: (value: string) => <MoneyText value={value} /> },
    { title: "净利润", dataIndex: "net_profit", align: "right", render: (value: string) => <MoneyText value={value} tone="auto" /> },
  ];
  return <ListPanelCard title="每日经营" primaryControl={range.picker} filters={teamFilter} activeFilterCount={Number(teamId != null)}
    notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}>
    <h3>每日经营明细</h3>
    <p className="muted">入库资金占用为当日入库且目前仍在库订单的累计支出减收入；出库利润按订单利润核算，未结束的分期暂不计入。净利润还包含符合条件的独立收支，且排除押金和内部划转。点击日期查看当天分润排行榜。</p>
    {teamId != null ? <p className="muted">按订单负责人当前所属团队统计；未关联订单的独立收支不计入。</p> : null}
    <DataTable<DailyPnlRow> columns={columns} rows={rows} loading={loading} rowKey="date"
      h5Summary={["date", "inbound_order_count", "inbound_occupied", "outbound_order_count", "outbound_profit"]}
      page={1} pageSize={10} total={rows.length} resetKey={JSON.stringify(range.params)} onPageChange={() => undefined}
      emptyText={error ? "每日经营数据不可用，请重新加载" : <ReportEmpty message="所选区间无经营数据" range={range} />} />
  </ListPanelCard>;
}
