import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import { dayScheduleError, type DayImageChanges, type DayPeriod, type DaySchedule } from "../lib/daySchedule";

export interface WorkbenchSummary {
  period: { from: string; to: string } | null;
  orders: { total_count: number } | null;
  personal_orders: number | null;
  personal_customers: number | null;
  personal_earnings: string | null;
  personal_earnings_pending: boolean;
  inventory: { cost_alert?: { cost: string; limit: string } | null; account_count: number; aging_count: number; overdue_count: number } | null;
  installments: { total_count: number; overdue_count: number } | null;
}

function scheduleFromResponse({ data }: { data: { schedule: DaySchedule } }) {
  if (!data?.schedule || dayScheduleError(data.schedule)) throw new Error("工作台时段配置无效，请重新加载");
  return data.schedule;
}

export const workbenchApi = {
  daySchedule: () => api.get<{ schedule: DaySchedule }>("/workbench/day-schedule",
    { bypassCache: true } as CacheAwareRequestConfig).then(scheduleFromResponse),
  saveDaySchedule: (schedule: DaySchedule, expected: DaySchedule, images: DayImageChanges) =>
    api.put<{ schedule: DaySchedule }>("/workbench/day-schedule", {
      schedule, expected_schedule: expected, ...(Object.keys(images).length ? { images } : {}),
    }).then(scheduleFromResponse),
  dayImage: (period: DayPeriod, digest: string) => api.get<Blob>(
    `/workbench/day-schedule/images/${period}/${encodeURIComponent(digest)}`,
    { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig,
  ).then(response => response.data),
  summary: (period?: { from: string; to: string } | null) => api.get<WorkbenchSummary>("/workbench/summary", { params: period === null ? { all_time: true } : period }).then((response) => response.data),
};
