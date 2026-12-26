import { H5PeriodTrendEmpty } from "@h5/shared/ui/H5PeriodTrendEmpty";
import { H5ReportHint } from "@h5/operations/reports/H5ReportHint";
import { DateField } from "@/shared/ui/DateField";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ReportTrendChart } from "@/shared/ui/charts/ReportTrendChart";
import { validDaily } from "../reportValidation";
/** 每日经营趋势覆盖截止日及之前 29 天，沿用明细的团队筛选。 */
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

export function useDailyTrend(teamId: number | null, anchor?: string) {
  const end = anchor || dayjs().format("YYYY-MM-DD");
  const start = dayjs(end).subtract(29, "day").format("YYYY-MM-DD");
  const query = useReport<{ items: DailyPnlRow[] }>(
    () => reportsApi.dailyPnl({ from: start, to: end, ...(teamId != null ? { team_id: teamId } : {}) }), [start, end, teamId],
    validDaily,
  );
  return { start, end, ...query };
}

export function DailyTrendChart({ trend, periodEnd, changeEnd, inspect }: { trend: ReturnType<typeof useDailyTrend>; periodEnd?: string; changeEnd: (value?: string) => void; inspect: (day: string) => void }) {
  const { start, data, loading, error } = trend;
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [metricKey, setMetricKey] = useState<Metric["key"]>("outbound_profit");
  const [selected, setSelected] = useState("");
  const activeDay = selected >= start && selected <= trend.end ? selected : trend.end;
  const available = metrics.filter((item) => !("customer" in item) || can("customer.read"));
  const metric = available.find((item) => item.key === metricKey) ?? metrics[0];
  const movement = metric.key === "inbound_order_count";
  const unit = metric.money ? "元" : metric.key.startsWith("new_") ? "个" : "单";
  const byDay = new Map((data?.items ?? []).map((item) => [item.date, item]));
  const points = Array.from({ length: 30 }, (_, index) => {
    const date = dayjs(start).add(index, "day").format("YYYY-MM-DD");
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
  return <section className="daily-trend" aria-label="近30日经营趋势">
    <div className="daily-trend__header"><h3><HelpHint label="近30日趋势" text="近 30 日趋势">
      {mobile ? <H5ReportHint kind="trend" /> : "默认截至今天，可选择历史截止日，含截止日共 30 天，随团队筛选变化。"}
    </HelpHint></h3>
      {!mobile && <span className="desktop-trend__unit">单位（{unit}）</span>}
      <label>趋势截止日 <DateField aria-label="趋势截止日" value={dayjs(trend.end)} allowClear
        disabledDate={date => date.isAfter(dayjs(), "day")} onChange={date => { changeEnd(date?.format("YYYY-MM-DD")); setSelected(""); }} /></label>
      {periodEnd && periodEnd < dayjs().format("YYYY-MM-DD") && <PermissionButton type="link" permission="report.read"
        onClick={() => { changeEnd(periodEnd); setSelected(""); }}>截至所选期末</PermissionButton>}
      <ToolbarSelect aria-label="趋势指标" value={metric.key} onChange={(value) => setMetricKey(value as Metric["key"])}
        options={available.map((item) => ({ value: item.key, label: item.label }))} />
    </div>
    {loading ? <p className="muted">趋势加载中…</p> : !error && data ?
      mobile && !data.items.length ? <H5PeriodTrendEmpty>趋势区间暂无经营记录</H5PeriodTrendEmpty> : <>{movement && <p className="muted">实线：入库单数　虚线：出库单数</p>}<ReportTrendChart selectedDate={selected === activeDay ? selected : undefined} onSelectDate={day => { setSelected(day); if (movement) inspect(day); }} key={metric.key} label={`近30日${metric.label}趋势`} unit={unit} points={points} /><PermissionButton type="link" permission="report.read" onClick={() => inspect(activeDay)}>
        查看 {activeDay} 当日明细</PermissionButton></> : null}
  </section>;
}
