import dayjs from "dayjs";
import type { ReportRange } from "../shared";

export const TREND_DAYS = 30;
export const HISTORY_DAYS = TREND_DAYS * 2;

/** 趋势与本期明细共用一份日数据，图表仍只展示截至所选日的 30 天。 */
export function dailyTrendRange(mobile: boolean, period: ReportRange["params"], anchor?: string) {
  const end = !mobile && anchor ? anchor : dayjs().format("YYYY-MM-DD");
  const days = mobile ? HISTORY_DAYS : TREND_DAYS;
  const start = dayjs(end).subtract(days - 1, "day").format("YYYY-MM-DD");
  const { from, to } = period;
  // 月末可能有 31 天，桌面趋势只展示最后 30 天。手动移动截止日时明细仍独立读取。
  const earliest = mobile ? start : dayjs(start).subtract(1, "day").format("YYYY-MM-DD");
  const sharedPeriod = (mobile || !anchor) && !!from && !!to && from >= earliest && from <= end && to >= end
    && to <= dayjs(end).add(31, "day").format("YYYY-MM-DD");
  const queryEnd = sharedPeriod ? to : end;
  return { end, days, sharedPeriod, params: { from: sharedPeriod && from < start ? from : start, to: queryEnd } };
}
