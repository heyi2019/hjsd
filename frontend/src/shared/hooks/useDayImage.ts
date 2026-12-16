import { useEffect, useState } from "react";
import { workbenchApi } from "../api/workbench.api";
import type { DayPeriod } from "../lib/daySchedule";
import { connectionRestored } from "../reload/recoveryPolicy";
import { useRequestSession } from "./useLatestRequest";

type LoadDayImage = (period: DayPeriod, digest: string, signal: AbortSignal) => Promise<Blob>;
const retryEvents = [connectionRestored, "focus", "online"] as const;

/** 只在当前页面持有临时 URL，换图或卸载时释放。默认通过登录凭证取图。 */
export function useDayImage(period: DayPeriod, digest?: string, readImage: LoadDayImage = workbenchApi.dayImage) {
  const key = digest ? period + digest : undefined;
  const session = useRequestSession(key);
  const [loaded, setLoaded] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    // 上一个临时地址已在清理时释放，切回同一时段也必须等本次请求完成。
    setLoaded(undefined);
    if (!key || !digest) return;
    const controller = new AbortController();
    let url: string | undefined;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      const token = session.start();
      try {
        const file = await readImage(period, digest, controller.signal);
        if (controller.signal.aborted || !session.isCurrent(token)) return;
        url = URL.createObjectURL(file);
        setLoaded({ key, url });
        for (const event of retryEvents) window.removeEventListener(event, load);
      } catch {
        if (controller.signal.aborted || !session.isCurrent(token)) return;
        setLoaded({ key });
        for (const event of retryEvents) window.addEventListener(event, load);
      } finally {
        pending = false;
      }
    };
    void load();
    return () => {
      controller.abort();
      for (const event of retryEvents) window.removeEventListener(event, load);
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, digest, period, readImage, session]);
  return key && loaded?.key === key ? loaded : undefined;
}
