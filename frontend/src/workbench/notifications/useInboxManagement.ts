import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { notificationsApi, type InboxAction } from "@/shared/api/notifications.api";
import { normalizeError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

export function useInboxManagement(scope: string, active: boolean, disabled: boolean, refresh: () => void) {
  const session = useRequestSession(scope);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(refresh);
  latest.current = refresh;
  useLayoutEffect(() => {
    busy.current = false;
    setPending(false);
    setError("");
  }, [scope]);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let checking = false;
    let revision: string | undefined;
    const check = async () => {
      if (checking || busy.current || document.hidden) return;
      checking = true;
      try {
        const next = await notificationsApi.revision();
        if (cancelled || busy.current) return;
        if (revision !== undefined && next !== revision) latest.current();
        revision = next;
      } catch { /* 版本查询失败保留当前列表，下一轮继续同步。 */ }
      finally { checking = false; }
    };
    const first = window.setTimeout(check, 500);
    const timer = window.setInterval(check, 5000);
    document.addEventListener("visibilitychange", check);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active, scope]);
  const run = async (action: InboxAction, ids: number[]) => {
    if (!active || busy.current || disabled || !ids.length) return false;
    const token = session.start();
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await notificationsApi.manage(action, ids);
      if (!session.isCurrent(token)) return false;
      latest.current();
      return true;
    } catch (cause) {
      if (session.isCurrent(token)) setError(normalizeError(cause).message);
      return false;
    } finally {
      if (session.isCurrent(token)) {
        busy.current = false;
        setPending(false);
      }
    }
  };
  return { run, error, pending, disabled };
}
