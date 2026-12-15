import { DesktopTrendChart } from "./DesktopTrendChart";
import { validDaily } from "./reportValidation";
/** 每日经营近 30 日趋势，独立于明细日期但共享团队筛选。 */
import { useState, type PointerEvent } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import dayjs from "dayjs";
import { reportsApi } from "../../shared/api/reports.api";
import type { DailyPnlRow } from "../../shared/api/types/reporting";
import { useSession } from "../../shared/state/session";
import { HelpHint } from "../../shared/ui";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { useReport } from "./shared";
import "./DailyTrendChart.css";

const metrics = [
  { key: "outbound_profit", label: "出库利润", money: true },
  { key: "inbound_order_count", label: "入库订单", money: false },
  { key: "inbound_occupied", label: "入库资金占用", money: true },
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
  const { start, end, data, loading, error } = trend;
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [metricKey, setMetricKey] = useState<Metric["key"]>("outbound_profit");
  const [hovered, setHovered] = useState<number | null>(null);
  const available = metrics.filter((item) => !("customer" in item) || can("customer.read"));
  const metric = available.find((item) => item.key === metricKey) ?? metrics[0];
  const unit = metric.money ? "元" : metric.key.startsWith("new_") ? "个" : "单";
  const byDay = new Map((data?.items ?? []).map((item) => [item.date, item]));
  const points = Array.from({ length: 30 }, (_, index) => {
    const date = dayjs(start).add(index, "day").format("YYYY-MM-DD");
    const value = Number(byDay.get(date)?.[metric.key] ?? 0);
    return { date, value: Number.isFinite(value) ? value : 0 };
  });
  const min = Math.min(0, ...points.map((point) => point.value));
  const max = Math.max(0, ...points.map((point) => point.value));
  const span = max - min || 1;
  const y = (value: number) => 170 - (value - min) / span * 150;
  const position = (index: number) => 20 + index * 960 / 29;
  const format = (value: number) => metric.money ? value.toFixed(2) : String(value);
  const updateCursor = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const x = (event.clientX - bounds.left) / bounds.width * 1000;
    setHovered(Math.max(0, Math.min(29, Math.round((x - 20) * 29 / 960))));
  };
  return <section className="daily-trend" aria-label="近30日经营趋势">
    <div className="daily-trend__header"><h3>近 30 日趋势<HelpHint label="近30日趋势">含今日，独立于明细日期筛选，随团队筛选变化。{metric.key === "inbound_occupied" ? "资金占用按目前仍在库订单统计。" : ""}</HelpHint></h3>
      {!mobile && <span className="desktop-trend__unit">单位（{unit}）</span>}
      <ToolbarSelect aria-label="趋势指标" value={metric.key} onChange={(value) => setMetricKey(value as Metric["key"])}
        options={available.map((item) => ({ value: item.key, label: item.label }))} />
    </div>
    {loading ? <p className="muted">趋势加载中…</p> : !error && data ? !mobile
      ? <DesktopTrendChart key={metric.key} label={`近30日${metric.label}趋势`} unit={unit}
          points={points.map((p, offset) => ({ ...p, offset, display: format(p.value) }))} />
      : <>
      <div className="daily-trend__readout">{hovered == null ? "点按或拖动查看每日数据" : `${points[hovered].date}：${format(points[hovered].value)} ${unit}`}</div>
      <div className="daily-trend__chart">
        <span className="daily-trend__max">{format(max)}</span><span className="daily-trend__min">{format(min)}</span>
        <svg role="img" aria-label={`近30日${metric.label}趋势`} viewBox="0 0 1000 190" preserveAspectRatio="none" onPointerDown={updateCursor} onPointerMove={updateCursor} onPointerLeave={(event) => { if (event.pointerType !== "touch") setHovered(null); }}>
          <desc>{points.map((point) => `${point.date}：${format(point.value)}`).join("；")}</desc>
          <line x1="20" x2="980" y1={y(0)} y2={y(0)} className="daily-trend__zero" />
          {hovered != null ? <line x1={position(hovered)} x2={position(hovered)} y1="20" y2="170" className="daily-trend__cursor" /> : null}
          <polyline points={points.map((point, index) => `${position(index)},${y(point.value)}`).join(" ")} className="daily-trend__line" />
          {points.map((point, index) => <circle key={point.date} cx={position(index)} cy={y(point.value)} r={hovered === index ? "6" : "3.5"} className="daily-trend__point"><title>{point.date}：{format(point.value)}</title></circle>)}
        </svg>
      </div>
      <div className="daily-trend__dates"><span>{start}</span><span>{end}</span></div>
    </> : null}
  </section>;
}
