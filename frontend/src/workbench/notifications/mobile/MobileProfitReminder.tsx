import { useEffect, useState } from "react";
import { notificationsApi } from "../../../shared/api/notifications.api";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";
import "./MobileProfitReminder.css";

export function MobileProfitReminder({ onOpen }: { onOpen: (id: number) => void }) {
  const request = useLatestRequest();
  const [target, setTarget] = useState<Awaited<ReturnType<typeof notificationsApi.pendingOrder>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const refresh = async () => {
      if (document.visibilityState === "hidden") return;
      const token = request.start();
      try {
        const next = await notificationsApi.pendingOrder();
        if (request.isCurrent(token)) {
          setTarget(next);
          setFailed(false);
        }
      } catch {
        if (request.isCurrent(token)) setFailed(true);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5 * 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      request.invalidate();
    };
  }, [request, retry]);
  if (failed) return <button type="button" className="workbench-reminder" onClick={() => setRetry((n) => n + 1)}>分润提醒加载失败，点击重试</button>;
  if (!target?.notification_id || !target.order_id || !target.order_no) return null;
  const id = target.notification_id;
  return <button type="button" className="workbench-reminder" onClick={() => onOpen(id)}>
    <span>最新未读 · {target.order_no}</span><strong>查看分润提醒</strong>
  </button>;
}
