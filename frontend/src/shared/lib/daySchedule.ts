export const dayPeriods = [
  { id: "predawn", label: "凌晨" },
  { id: "morning", label: "上午" },
  { id: "noon", label: "中午" },
  { id: "afternoon", label: "下午" },
  { id: "evening", label: "晚上" },
] as const;

export type DayPeriod = typeof dayPeriods[number]["id"];
export type DaySchedule = Record<DayPeriod, { start: string; greeting: string; image?: string }>;
export type DayImageChanges = Partial<Record<DayPeriod, string | null>>;
export type DayScheduleIssue = { id: DayPeriod; field: "start" | "greeting"; message: string };

export const defaultDaySchedule: DaySchedule = {
  predawn: { start: "00:00", greeting: "凌晨好" },
  morning: { start: "06:00", greeting: "上午好" },
  noon: { start: "11:00", greeting: "中午好" },
  afternoon: { start: "13:00", greeting: "下午好" },
  evening: { start: "18:00", greeting: "晚上好" },
};

export function dayScheduleError(schedule: DaySchedule): DayScheduleIssue | undefined {
  let previous = "";
  for (const { id, label } of dayPeriods) {
    const item = schedule[id];
    if (typeof item?.start !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.start)) {
      return { id, field: "start", message: `请填写${label}的开始时间` };
    }
    if (item.start <= previous) return { id, field: "start", message: `${label}的开始时间须晚于 ${previous}` };
    if (typeof item.greeting !== "string" || !item.greeting.trim()) {
      return { id, field: "greeting", message: `请填写${label}的欢迎语` };
    }
    if ([...item.greeting.trim()].length > 40) {
      return { id, field: "greeting", message: `${label}的欢迎语最多 40 个字` };
    }
    previous = item.start;
  }
}

export function dayPeriodAt(schedule: DaySchedule, now: Date): DayPeriod {
  // 时间统一为 24 小时制 HH:mm。午夜到首段开始前，延续前一晚。
  const time = now.toTimeString().slice(0, 5);
  let active: DayPeriod = "evening";
  for (const { id } of dayPeriods) {
    if (schedule[id].start > time) break;
    active = id;
  }
  return active;
}
