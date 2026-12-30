import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { H5ReportHint } from "@h5/operations/reports/H5ReportHint";
import { H5DailyTrendWindow } from "@h5/operations/reports/daily/H5DailyTrendWindow";
import { DateField } from "@/shared/ui/DateField";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";
import { validDaily } from "../reportValidation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { money } from "@/shared/lib/format";
import dayjs from "dayjs";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { DailyPnlRow } from "../../../shared/api/types/reporting";
import { useSession } from "../../../shared/state/session";
import { ErrorBanner, HelpHint } from "../../../shared/ui";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
import { useReport, type ReportRange } from "../shared";

const metrics = [
  { key: "outbound_profit", label: "已核算订单利润", money: true },
  { key: "operating_profit", label: "经营利润", money: true },
  { key: "net_profit", label: "净利润", money: true },
  { key: "inbound_order_count", label: "入库 / 出库", money: false },
  { key: "recognized_order_count", label: "已核算订单数", money: false },
  { key: "new_customer_count", label: "新增客户数", money: false, customer: true },
  { key: "new_lead_count", label: "新增需求数", money: false, customer: true },
] as const;
type Metric = (typeof metrics)[number];
const TREND_DAYS = 30;
const HISTORY_DAYS = TREND_DAYS * 2;
type TrendBatch = { byDay: Map<string, DailyPnlRow>; loadedDays: number };

function useTrendReport(start: string, end: string, teamId: number | null) {
  const params = { from: start, to: end, ...(teamId != null ? { team_id: teamId } : {}) };
  return useReport(() => reportsApi.dailyPnl(params), [start, end, teamId], validDaily,
    true, () => peekReport("dailyPnl", params));
}

export function useDailyTrend(teamId: number | null, anchor: string | undefined, period: ReportRange["params"]) {
  const mobile = useH5Viewport();
  const end = !mobile && anchor ? anchor : dayjs().format("YYYY-MM-DD");
  const days = mobile ? HISTORY_DAYS : TREND_DAYS;
  const start = dayjs(end).subtract(days - 1, "day").format("YYYY-MM-DD");
  // 当前月度期间与趋势按天同源。一次取足两者，未来日期只供明细使用。
  const { from, to } = period;
  const sharedPeriod = mobile && !!from && !!to && from >= start && from <= end && to >= end
    && to <= dayjs(end).add(31, "day").format("YYYY-MM-DD");
  const queryEnd = sharedPeriod ? to : end;
  const query = useTrendReport(start, queryEnd, teamId);
  // 折线和明细共用日期索引。切换团队或重新取数后，旧批次不再参与查询。
  const first = useMemo<TrendBatch>(() => ({
    byDay: new Map(query.data?.items.map(row => [row.date, row])),
    loadedDays: days,
  }), [query.data, days]);
  const [history, setHistory] = useState<TrendBatch & { first: TrendBatch }>();
  const current = history?.first === first ? history : first;
  const append = useCallback((items: DailyPnlRow[]) => {
    const byDay = new Map(current.byDay);
    for (const row of items) byDay.set(row.date, row);
    setHistory({ first, byDay, loadedDays: current.loadedDays + HISTORY_DAYS });
  }, [first, current]);
  return { end, teamId, mobile, sharedPeriod, byDay: current.byDay, limit: current.loadedDays - TREND_DAYS, append, ...query };
}

/** 接近历史边缘再读取上一段。请求期间保留已有折线和当前手势。 */
function EarlierDays({ end, teamId, append }: {
  end: string; teamId: number | null; append: (rows: DailyPnlRow[]) => void;
}) {
  const start = dayjs(end).subtract(HISTORY_DAYS - 1, "day").format("YYYY-MM-DD");
  const { data, error, reload } = useTrendReport(start, end, teamId);
  useEffect(() => { if (data) append(data.items); }, [data, append]);
  return error ? <ErrorBanner error={error} onRetry={reload} retryText="重新加载历史趋势" /> : null;
}

export function DailyTrendChart({ trend, periodEnd, changeEnd, inspect }: { trend: ReturnType<typeof useDailyTrend>; periodEnd?: string; changeEnd: (value?: string) => void; inspect: (day: string) => void }) {
  const { data, loading, error, mobile } = trend;
  const { can } = useSession();
  const [metricKey, setMetricKey] = useState<Metric["key"]>("outbound_profit");
  const today = dayjs().format("YYYY-MM-DD");
  const available = metrics.filter((item) => !("customer" in item) || can("customer.read"));
  const metric = available.find((item) => item.key === metricKey) ?? metrics[0];
  const unit = metric.money ? "元" : metric.key.startsWith("new_") ? "个" : "单";
  const label = mobile ? "30日" : "近30日";
  return <section className="daily-trend" aria-label={label + "经营趋势"}>
    <div className="daily-trend__header"><h3><HelpHint label={label + "趋势"} text={mobile ? "30 日趋势" : "近 30 日趋势"}>
      {mobile ? <H5ReportHint kind="trend" /> : "默认截至今天，可选择历史截止日，含截止日共 30 天，随团队筛选变化。"}
    </HelpHint></h3>
      {!mobile && <>
        <span className="desktop-trend__unit">单位（{unit}）</span>
        <label>趋势截止日 <DateField aria-label="趋势截止日" value={dayjs(trend.end)} allowClear
          disabledDate={date => date.isAfter(dayjs(), "day")} onChange={date => changeEnd(date?.format("YYYY-MM-DD"))} /></label>
        {periodEnd && periodEnd < today && <PermissionButton type="link" permission="report.read"
          onClick={() => changeEnd(periodEnd)}>截至所选期末</PermissionButton>}
      </>}
      <ToolbarSelect aria-label="趋势指标" value={metric.key} onChange={(value) => setMetricKey(value as Metric["key"])}
        options={available.map((item) => ({ value: item.key, label: item.label }))} />
    </div>
    <ChartRegion loading={loading} height={mobile ? 243 : 235}>
      {!error && data && <DailyTrendSeries key={`${trend.teamId}-${trend.end}-${mobile}`} trend={trend}
        metric={metric} unit={unit} inspect={inspect} />}
    </ChartRegion>
  </section>;
}

function DailyTrendSeries({ trend, metric, unit, inspect }: {
  trend: ReturnType<typeof useDailyTrend>;
  metric: Metric; unit: string; inspect: (day: string) => void;
}) {
  const { end: latest, teamId, mobile, byDay, limit, append } = trend;
  const [selected, setSelected] = useState("");
  const [offset, setOffset] = useState(0);
  const [furthest, setFurthest] = useState(0);
  const move = (next: number) => {
    if (next === offset) return;
    setSelected("");
    setOffset(next);
    setFurthest(previous => Math.max(previous, next));
  };
  const end = dayjs(latest).subtract(offset, "day").format("YYYY-MM-DD");
  const firstDay = dayjs(end).subtract(TREND_DAYS - 1, "day");
  const activeDay = selected || end;
  const movement = metric.key === "inbound_order_count";
  const points = Array.from({ length: TREND_DAYS }, (_, index) => {
    const date = firstDay.add(index, "day").format("YYYY-MM-DD");
    const row = byDay.get(date);
    const raw = row ? row[metric.key] : 0;
    const numeric = typeof raw === "number" || (typeof raw === "string" && /^-?\d+(?:\.\d+)?$/.test(raw)) ? Number(raw) : NaN;
    const value = Number.isFinite(numeric) && (metric.money || (Number.isSafeInteger(numeric) && numeric >= 0)) ? numeric : null;
    const display = value == null ? "数据缺失" : metric.money ? money(raw) : String(value);
    if (movement) {
      const outbound = row ? row.outbound_order_count : 0;
      const secondary = typeof outbound === "number" && Number.isSafeInteger(outbound) && outbound >= 0 ? outbound : null;
      return { date, offset: index, value, secondary, display: `入库 ${display} / 出库 ${secondary ?? "数据缺失"}` };
    }
    return { date, offset: index, value, display: mobile ? display : display.replace(/,/g, "") };
  });
  const empty = mobile && !points.some(point => byDay.has(point.date));
  const chart = empty ? <>
    <H5PeriodTrendEmpty>趋势区间暂无经营记录</H5PeriodTrendEmpty>
    <div className="h5-daily-trend-range">{firstDay.format("YYYY-MM-DD")} 至 {end} · 拖动逐日查看</div>
  </> : <>
    {movement && <p className="muted">实线：入库单数　虚线：出库单数</p>}
    <ReportTrendChart key={metric.key} label={`${mobile ? "30日" : "近30日"}${metric.label}趋势`}
      unit={unit} points={points} panByDay={mobile} selectedDate={selected || undefined}
      onSelectDate={day => { setSelected(day); if (movement) inspect(day); }} />
  </>;
  return <>
    {mobile ? <H5DailyTrendWindow days={TREND_DAYS} offset={offset} limit={limit} onChange={move}>
      {chart}
    </H5DailyTrendWindow> : chart}
    {!empty && <PermissionButton type="link" permission="report.read" onClick={() => inspect(activeDay)}>
      查看 {activeDay} 当日明细</PermissionButton>}
    {mobile && limit - furthest <= TREND_DAYS / 2 &&
      <EarlierDays end={dayjs(latest).subtract(limit + TREND_DAYS, "day").format("YYYY-MM-DD")} teamId={teamId} append={append} />}
  </>;
}
