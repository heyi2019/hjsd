import { useSyncExternalStore } from "react";
import { dayPeriodAt, defaultDaySchedule } from "../lib/daySchedule";

// 顶栏和问候语共用设备时间。对齐整分钟，切回后台挂起的页面时立即校时。
const listeners = new Set<() => void>();
let timer: number;
function sync() {
  window.clearTimeout(timer);
  timer = window.setTimeout(sync, 60_000 - Date.now() % 60_000);
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void) {
  if (!listeners.size) {
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    }
  };
}

const inactive = () => () => {};

export function useDayPeriod(active = true, schedule = defaultDaySchedule) {
  const period = useSyncExternalStore(active ? subscribe : inactive, () => dayPeriodAt(schedule, new Date()));
  return { period, greeting: schedule[period].greeting.trim(), night: period === "predawn" || period === "evening" };
}

// 用户可以将凌晨设在零点之后，日期仍须在当地午夜刷新。
export function useDeviceDay(active: boolean) {
  return useSyncExternalStore(active ? subscribe : inactive, () => new Date().setHours(0, 0, 0, 0));
}
