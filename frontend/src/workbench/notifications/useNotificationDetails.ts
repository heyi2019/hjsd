import { useRef, useState } from "react";
import { notificationsApi, type ProfitNotificationDetail } from "../../shared/api/notifications.api";

const BATCH_SIZE = 10;

/** 消息摘要独立加载；旧分页的响应不能覆盖新分类或新用户。 */
export function useNotificationDetails(isCurrent: (generation: number) => boolean) {
  const [details, setDetails] = useState<Record<number, ProfitNotificationDetail>>({});
  const [failed, setFailed] = useState<number[]>([]);
  const [pending, setPending] = useState<number[]>([]);
  const [retrying, setRetrying] = useState(false);
  const retryInFlight = useRef<symbol | null>(null);

  const reset = () => { retryInFlight.current = null; setDetails({}); setFailed([]); setPending([]); setRetrying(false); };
  const load = async (ids: number[], generation: number) => {
    if (!ids.length) return;
    const batch = new Set(ids);
    setPending((current) => [...new Set([...current, ...batch])]);
    try {
      const result = await notificationsApi.profitDetails(ids);
      if (!isCurrent(generation)) return;
      setDetails((current) => ({ ...current, ...Object.fromEntries(result.map((item) => [item.notification_id, item])) }));
      setFailed((current) => current.filter((id) => !batch.has(id)));
    } catch {
      if (isCurrent(generation)) setFailed((current) => [...new Set([...current, ...ids])]);
    } finally {
      if (isCurrent(generation)) setPending((current) => current.filter((id) => !batch.has(id)));
    }
  };
  const retry = async (generation: number) => {
    if (retryInFlight.current || !failed.length) return;
    const token = Symbol();
    retryInFlight.current = token;
    setRetrying(true);
    try {
      for (let offset = 0; offset < failed.length; offset += BATCH_SIZE) {
        if (!isCurrent(generation)) return;
        await load(failed.slice(offset, offset + BATCH_SIZE), generation);
      }
    } finally {
      if (retryInFlight.current === token) {
        retryInFlight.current = null;
        if (isCurrent(generation)) setRetrying(false);
      }
    }
  };
  return { details, failed, pending, retrying, reset, load, retry };
}
