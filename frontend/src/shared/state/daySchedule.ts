import { scheduleEntry } from "./settingsEntryRead";
import { createContext, useEffect, useState } from "react";
import { workbenchApi } from "../api/workbench.api";
import { useRequestSession } from "../hooks/useLatestRequest";
import { dayScheduleError, defaultDaySchedule, type DaySchedule } from "../lib/daySchedule";
import { connectionRestored } from "../reload/recoveryPolicy";

export const DayScheduleContext = createContext(defaultDaySchedule);
const changed = "workbench-day-schedule-changed";

export function announceDaySchedule(schedule: DaySchedule) {
  window.dispatchEvent(new CustomEvent(changed, { detail: schedule }));
}

/** 整个登录会话只读一份服务端配置。前台每分钟校正，切回页面或重连时立即刷新。 */
export function useSystemDaySchedule(owner: string | null, initialWait?: () => Promise<void> | undefined) {
  const [schedule, setSchedule] = useState(defaultDaySchedule);
  const session = useRequestSession(owner);
  useEffect(() => {
    if (!owner) {
      setSchedule(defaultDaySchedule);
      return;
    }
    let initial = true;
    const load = async () => {
      scheduleEntry.clear();
      if (document.hidden) return;
      const token = session.start();
      // 同步触发的聚焦、恢复可见和重连只读取一次。保存或退出也会使排队的读取失效。
      // 工作台首读与消息共用汇总的等待窗口，其他入口和定时刷新只让出一次微任务。
      await (initial ? initialWait?.() : undefined);
      if (!session.isCurrent(token) || document.visibilityState === "hidden") return;
      try {
        const response = workbenchApi.daySchedule();
        if (initial) scheduleEntry.offer(response, () => session.isCurrent(token));
        initial = false;
        const next = await response;
        if (!session.isCurrent(token) || !next || dayScheduleError(next)) return;
        setSchedule(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
      } catch {
        // 离线保留本会话最近的有效配置；首次加载失败使用内置场景，重连再获取。
      }
    };
    const saved = (event: Event) => {
      scheduleEntry.clear();
      session.invalidate();
      setSchedule((event as CustomEvent<DaySchedule>).detail);
    };
    void load();
    const timer = window.setInterval(load, 60_000);
    window.addEventListener(changed, saved);
    window.addEventListener("focus", load);
    window.addEventListener(connectionRestored, load);
    document.addEventListener("visibilitychange", load);
    return () => {
      scheduleEntry.clear();
      window.clearInterval(timer);
      window.removeEventListener(changed, saved);
      window.removeEventListener("focus", load);
      window.removeEventListener(connectionRestored, load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [owner, session, initialWait]);
  return owner ? schedule : defaultDaySchedule;
}
