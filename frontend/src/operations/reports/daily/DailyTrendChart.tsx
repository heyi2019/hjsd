import { ReportTrendChart } from "../charts/ReportTrendChart";
import { validDaily } from "../reportValidation";
/** 每日经营近 30 日趋势，独立于明细日期但共享团队筛选。 */
import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { money } from "@/shared/lib/format";
import dayjs from "dayjs";
import { reportsApi } from "../../../shared/api/reports.api";
import type { DailyPnlRow } from "../../../shared/api/types/reporting";
import { useSession } from "../../../shared/state/session";
import { HelpHint } from "../../../shared/ui";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
import { useReport } from "../shared";
import "./DailyTrendChart.css";

const metrics = [
  { key: "outbound_profit", label: "已核算订单利润", money: true },
  { key: "operating_profit", label: "经营利润", money: true },
  { key: "net_profit", label: "净利润", money: true },
  { key: "inbound_order_count", label: "入库订单", money: false },
  { key: "inbound_occupied", label: "入库资金占用", money: true },
  { key: "recognized_order_count", label: "已核算订单数", money: false },
  { key: "outbound_order_count", label: "出库订单", money: false },
  { key: "new_customer_count", label: "新增客户数", money: false, customer: true },
  { key: "new_lead_count", label: "新增需求数", money: false, customer: true },
] as const;
type Metric = (typeof metrics)[number];

export function useDailyTrend(teamId: number | null) {
  const end = dayjs().format("YYYY-MM-DD");
  const start = dayjs(end).subtract(29, "day").format("YYYY-MM-DD");
  const query = useReport<{ items: DailyPnlRow[] }>(
    () => reportsApi.dailyPnl({ from: start, to: end, ...(teamId != null ? { team_id: teamId } : {}) }), [start, end, teamId],
    validDaily,
  );
  return { start, end, ...query };
}

export function DailyTrendChart({ trend }: { trend: ReturnType<typeof useDailyTrend> }) {
  const { start, data, loading, error } = trend;
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [metricKey, setMetricKey] = useState<Metric["key"]>("outbound_profit");
  const available = metrics.filter((item) => !("customer" in item) || can("customer.read"));
  const metric = available.find((item) => item.key === metricKey) ?? metrics[0];
  const unit = metric.money ? "元" : metric.key.startsWith("new_") ? "个" : "单";
  const byDay = new Map((data?.items ?? []).map((item) => [item.date, item]));
  const points = Array.from({ length: 30 }, (_, index) => {
    const date = dayjs(start).add(index, "day").format("YYYY-MM-DD");
    const row = byDay.get(date);
    const raw = row ? row[metric.key] : 0;
    const numeric = typeof raw === "number" || (typeof raw === "string" && /^-?\d+(?:\.\d+)?$/.test(raw)) ? Number(raw) : NaN;
    const value = Number.isFinite(numeric) && (metric.money || (Number.isSafeInteger(numeric) && numeric >= 0)) ? numeric : null;
    const display = value == null ? "数据缺失" : metric.money ? money(raw) : String(value);
    return { date, offset: index, value, display: mobile ? display : display.replace(/,/g, "") };
  });
  return <section className="daily-trend" aria-label="近30日经营趋势">
    <div className="daily-trend__header"><h3>近 30 日趋势<HelpHint label="近30日趋势">含今日，独立于明细日期筛选，随团队筛选变化。{metric.key === "inbound_occupied" ? "资金占用按目前仍在库订单统计。" : ""}</HelpHint></h3>
      {!mobile && <span className="desktop-trend__unit">单位（{unit}）</span>}
      <ToolbarSelect aria-label="趋势指标" value={metric.key} onChange={(value) => setMetricKey(value as Metric["key"])}
        options={available.map((item) => ({ value: item.key, label: item.label }))} />
    </div>
    {loading ? <p className="muted">趋势加载中…</p> : !error && data ?
      <ReportTrendChart key={metric.key} label={`近30日${metric.label}趋势`} unit={unit} points={points} /> : null}
  </section>;
}
