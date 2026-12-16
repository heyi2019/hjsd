import { useEffect, useState } from "react";
import { loginBackgroundApi } from "../../shared/api/loginBackground.api";
import { useDayImage } from "../../shared/hooks/useDayImage";
import { useDayPeriod } from "../../shared/hooks/useDayPeriod";
import { defaultDaySchedule } from "../../shared/lib/daySchedule";
import { connectionRestored } from "../../shared/reload/recoveryPolicy";

/** 登录页使用同一份服务端时段配置。背景加载独立于认证和表单。 */
export function useLoginBackground() {
  const [schedule, setSchedule] = useState(defaultDaySchedule);

  useEffect(() => {
    let active = true;
    let pending: AbortController | undefined;
    const refresh = async () => {
      if (pending || document.visibilityState === "hidden") return;
      const controller = new AbortController();
      pending = controller;
      const timeout = window.setTimeout(() => controller.abort(), 15_000);
      try {
        const next = await loginBackgroundApi.schedule(controller.signal);
        if (active && !controller.signal.aborted) setSchedule(next);
      } catch {
        if (active) setSchedule(defaultDaySchedule);
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    };

    void refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener(connectionRestored, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      pending?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener(connectionRestored, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const { period } = useDayPeriod(true, schedule);
  const image = useDayImage(period, schedule[period].image, loginBackgroundApi.image);
  return { period, imageUrl: image?.url };
}
