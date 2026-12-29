import { useState } from "react";
import { H5DatePickerSheet } from "@h5/shared/ui/H5DatePickerSheet";
import { useListFilterFocus } from "./filters/ListFilterFocus";
import { DatePicker, Space } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { currentReportPeriod, previousReportPeriod, samePeriod, type ReportPeriod } from "../lib/reportPeriod";
import { useBusinessPeriodStartDay, type PeriodState } from "../state/businessPeriod";
import "./BusinessPeriodPicker.css";

type Range = [Dayjs, Dayjs];
export type BusinessPeriodPickerProps = {
  label?: string;
  className?: string;
  placeholder?: [string, string];
  showPresetsOutsideFilter?: boolean;
  part?: "range" | "presets";
} & (
  | { state: PeriodState; onSelect?: () => void }
  | { value: Range | null; onChange: (value: Range | null) => void }
);

function toRange(period: ReportPeriod | null): Range | null {
  return period && [dayjs(period.from), dayjs(period.to)];
}

function toPeriod(range: Range | null): ReportPeriod | null {
  return range && { from: range[0].format("YYYY-MM-DD"), to: range[1].format("YYYY-MM-DD") };
}

/** 联动报表沿用共享期间，独立列表只读取起始日，日期始终由各自页面保存。 */
export function BusinessPeriodPicker(props: BusinessPeriodPickerProps) {
  const targets = useListFilterFocus();
  const mobile = useH5Viewport();
  const configuredDay = useBusinessPeriodStartDay();
  const shared = "state" in props;
  const startDay = shared ? (props.state.ready ? props.state.startDay : null) : configuredDay;
  const period = shared ? props.state.period : toPeriod(props.value);
  const today = dayjs();
  const current = startDay === null ? null : currentReportPeriod(today, startDay);
  const previous = startDay === null ? null : previousReportPeriod(today, startDay);
  const disabled = shared && !props.state.ready;

  const [open, setOpen] = useState(false);
  const value = shared ? toRange(period) : props.value;

  function apply(range: Range | null) {
    setOpen(false);
    if (!shared) return props.onChange(range);
    const selected = toPeriod(range);
    if (selected) {
      props.onSelect?.();
      props.state.setPeriod(selected);
    }
  }

  function choose(preset: "current" | "previous" | "all") {
    if (!shared) {
      props.onChange(toRange(preset === "current" ? current : preset === "previous" ? previous : null));
      return;
    }
    props.onSelect?.();
    if (preset === "current") props.state.useCurrentPeriod();
    else if (preset === "previous") props.state.usePreviousPeriod();
    else props.state.useAllPeriods();
  }

  return <Space className="ui-toolbar-period" size="small" wrap>
    {props.part !== "presets" && <DatePicker.RangePicker
      aria-label={props.label ?? "当期日期区间"} className={props.className}
      placeholder={props.placeholder ?? ["开始日期", "结束日期"]} format="YYYY-MM-DD"
      separator={mobile ? "至" : undefined}
      size="small" placement="bottomLeft" classNames={{ popup: { root: "compact-date-range-picker" } }}
      value={value} allowClear={!shared} allowEmpty={shared ? [true, true] : undefined} disabled={disabled}
      inputReadOnly={mobile} open={mobile ? false : undefined}
      onOpenChange={next => { if (mobile && next) setOpen(true); }}
      onChange={next => apply(next?.[0] && next[1] ? [next[0], next[1]] : null)}
    />}
    {mobile && open && !disabled && <H5DatePickerSheet range value={value} onClose={() => setOpen(false)} onPick={apply} />}
    {props.part !== "range" && <Space className="ui-toolbar-presets" size="small">
      <button ref={targets?.currentPeriod} type="button" className="ui-period-shortcut" disabled={!current} aria-pressed={!!current && samePeriod(period, current)} onClick={() => choose("current")}>本期</button>
      <button type="button" className="ui-period-shortcut" disabled={!previous} aria-pressed={!!previous && samePeriod(period, previous)} onClick={() => choose("previous")}>上期</button>
      <button ref={targets?.allPeriods} type="button" className="ui-period-shortcut" disabled={disabled} aria-pressed={period === null} onClick={() => choose("all")}>全部</button>
    </Space>}
  </Space>;
}
