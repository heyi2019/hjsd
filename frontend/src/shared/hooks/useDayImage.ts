import { useEffect, useState } from "react";
import { workbenchApi } from "../api/workbench.api";
import type { DayPeriod } from "../lib/daySchedule";
import { connectionRestored } from "../reload/recoveryPolicy";
import { useRequestSession } from "./useLatestRequest";

/** 通过登录凭证取图，只在当前页面持有临时 URL，换图或卸载时释放。 */
export function useDayImage(period: DayPeriod, digest?: string) {
  const key = digest ? period + digest : undefined;
  const session = useRequestSession(key);
  const [loaded, setLoaded] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    // 上一个临时地址已在清理时释放，切回同一时段也必须等本次请求完成。
    setLoaded(undefined);
    if (!key || !digest) return;
    let url: string | undefined;
    const load = async () => {
      const token = session.start();
      try {
        const file = await workbenchApi.dayImage(period, digest);
        if (!session.isCurrent(token)) return;
        url = URL.createObjectURL(file);
        setLoaded({ key, url });
        window.removeEventListener(connectionRestored, load);
        window.removeEventListener("focus", load);
      } catch {
        if (!session.isCurrent(token)) return;
        setLoaded({ key });
        window.addEventListener(connectionRestored, load);
        window.addEventListener("focus", load);
      }
    };
    void load();
    return () => {
      window.removeEventListener(connectionRestored, load);
      window.removeEventListener("focus", load);
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, digest, period, session]);
  return key && loaded?.key === key ? loaded : undefined;
}
