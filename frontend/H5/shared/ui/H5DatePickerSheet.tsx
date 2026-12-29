import { Drawer, type DatePickerProps } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import { useMemo, useRef, useState } from "react";
import { useH5AdaptiveSheet } from "../hooks/useH5AdaptiveSheet";

type Props = { onClose: () => void } & (
  | { range: true; value: [Dayjs, Dayjs] | null; onPick: (dates: [Dayjs, Dayjs]) => void }
  | { range?: false; value?: Dayjs | null; withTime: boolean; disabledDate?: DatePickerProps["disabledDate"]; onPick: (date: Dayjs) => void }
);

const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const dateKey = "YYYY-MM-DD";

export function H5DatePickerSheet(props: Props) {
  const calendar = useRef<HTMLDivElement>(null);
  useH5AdaptiveSheet(calendar, true);
  const today = dayjs();
  const initial = props.range ? props.value?.[0] : props.value;
  const [month, setMonth] = useState(() => (initial ?? today).startOf("month"));
  const [draft, setDraft] = useState<Dayjs>();
  const [hour, setHour] = useState<number>();
  const choosingTime = !props.range && draft;
  const title = props.range ? (draft ? "选择结束日期" : "选择开始日期")
    : choosingTime ? (hour === undefined ? "选择小时" : "选择分钟") : "选择日期";
  const start = draft ?? initial;
  const end = props.range && !draft ? props.value?.[1] : undefined;
  const todayKey = today.format(dateKey);
  const startKey = start?.format(dateKey);
  const endKey = end?.format(dateKey);
  const year = month.year();
  const yearOptions = useMemo(() => Array.from({ length: 201 }, (_, i) => {
    const y = year - 100 + i;
    return <option key={y} value={y}>{y}年</option>;
  }), [year]);
  const disabled = (date: Dayjs) => !props.range && props.disabledDate?.(date, { type: "date" });

  function pick(date: Dayjs) {
    if (props.range) {
      if (!draft) {
        setDraft(date);
        setMonth(date.startOf("month"));
      } else {
        props.onPick(date.isBefore(draft) ? [date, draft] : [draft, date]);
      }
    } else if (props.withTime) {
      setDraft(date);
    } else {
      props.onPick(date);
    }
  }

  return <Drawer open placement="bottom" height="auto" push={false} rootClassName="h5-date-sheet h5-sheet-adaptive"
    onClose={props.onClose} title={title} extra={<button type="button" onClick={props.onClose}>取消</button>} closable={false}>
    <div className="h5-calendar" ref={calendar}>
      {props.range && <div className="h5-calendar__summary" aria-live="polite">
        <button type="button" onClick={() => { setDraft(undefined); if (start) setMonth(start.startOf("month")); }}>
          {start?.format(dateKey) ?? "开始日期"}
        </button>
        至
        <span>{end?.format(dateKey) ?? "结束日期"}</span>
      </div>}
      {choosingTime && !props.range ? <>
        <div className="h5-calendar__summary">
          <button type="button" onClick={() => hour === undefined ? setDraft(undefined) : setHour(undefined)}>返回</button>
          <strong>{draft.format(dateKey)} {hour === undefined ? "--" : String(hour).padStart(2, "0")}:--</strong>
        </div>
        <div className={hour === undefined ? "h5-calendar__hours" : "h5-calendar__minutes"}>
          {Array.from({ length: hour === undefined ? 24 : 60 }, (_, index) =>
            <button type="button" key={index} onClick={() => hour === undefined
              ? setHour(index) : props.onPick(draft.hour(hour).minute(index))}>
              {String(index).padStart(2, "0")}
            </button>)}
        </div>
      </> : <>
        <div className="h5-calendar__nav">
          <button type="button" aria-label="上个月" onClick={() => setMonth(month.subtract(1, "month"))}>‹</button>
          <select aria-label="年份" value={month.year()} onChange={e => setMonth(month.year(Number(e.target.value)))}>
            {yearOptions}
          </select>
          <select aria-label="月份" value={month.month()} onChange={e => setMonth(month.month(Number(e.target.value)))}>
            {Array.from({ length: 12 }, (_, i) => <option key={i} value={i}>{i + 1}月</option>)}
          </select>
          <button type="button" aria-label="下个月" onClick={() => setMonth(month.add(1, "month"))}>›</button>
        </div>
        <div className="h5-calendar__days">
          {weekdays.map(day => <span key={day}>{day}</span>)}
          {Array.from({ length: (month.day() + 6) % 7 }, (_, i) => <span key={i} />)}
          {Array.from({ length: month.daysInMonth() }, (_, i) => {
            const date = month.date(i + 1);
            const key = date.format(dateKey);
            return <button key={key} type="button" aria-label={key} disabled={disabled(date)}
              aria-current={key === todayKey ? "date" : undefined}
              aria-pressed={key === startKey || key === endKey}
              className={start && end && date.isAfter(start, "day") && date.isBefore(end, "day") ? "in-range" : undefined}
              onClick={() => pick(date)}>{i + 1}</button>;
          })}
        </div>
        <button type="button" disabled={disabled(today.startOf("day"))} onClick={() => pick(today.startOf("day"))}>今天</button>
      </>}
    </div>
  </Drawer>;
}
