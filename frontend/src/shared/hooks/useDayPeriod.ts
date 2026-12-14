import { useSyncExternalStore } from "react";

const greetings = {
  predawn: "凌晨好",
  morning: "上午好",
  noon: "中午好",
  afternoon: "下午好",
  evening: "晚上好",
};

function currentPeriod(): keyof typeof greetings {
  const hour = new Date().getHours();
  if (hour < 6) return "predawn";
  if (hour < 11) return "morning";
  if (hour < 13) return "noon";
  if (hour < 18) return "afternoon";
  return "evening";
}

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

export function useDayPeriod(active = true) {
  const period = useSyncExternalStore(active ? subscribe : inactive, currentPeriod);
  return { period, greeting: greetings[period], night: period === "predawn" || period === "evening" };
}
