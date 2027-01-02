import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { notificationsApi, type InboxAction } from "@/shared/api/notifications.api";
import { normalizeError } from "@/shared/api/client";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useSession } from "@/shared/state/session";

// 同一权限范围下，待办和主消息列表只轮询一次版本号，不共享消息内容。
type Listener = (revision: string) => void;
const watchers = new Map<string, { listeners: Set<Listener>; stop: () => void }>();
let lastCheck: { key: string; at: number } | undefined;

function subscribeRevision(key: string, notify: Listener) {
  let watcher = watchers.get(key);
  if (!watcher) {
    const listeners = new Set<Listener>();
    let checking = false;
    let stopped = false;
    let timer: number;
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, delay);
    };
    const check = async () => {
      if (stopped || checking || document.hidden || !listeners.size) return;
      const now = performance.now();
      if (lastCheck?.key === key && now >= lastCheck.at && now - lastCheck.at < 1000) {
        schedule(5000);
        return;
      }
      lastCheck = { key, at: now };
      checking = true;
      try {
        const next = await notificationsApi.revision();
        listeners.forEach(listener => listener(next));
      } catch { /* 保留现有列表，下一轮继续同步。 */ }
      finally {
        checking = false;
        if (!stopped) schedule(5000);
      }
    };
    schedule(500);
    document.addEventListener("visibilitychange", check);
    watcher = { listeners, stop: () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    } };
    watchers.set(key, watcher);
  }
  watcher.listeners.add(notify);
  return () => {
    watcher.listeners.delete(notify);
    if (!watcher.listeners.size) {
      watcher.stop();
      watchers.delete(key);
    }
  };
}

export function useInboxManagement(scope: string, active: boolean, disabled: boolean, refresh: (managed?: InboxAction) => void) {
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
  const { dataOwnerKey, role, teamIds, ownerScope, permissions } = useSession();
  const access = JSON.stringify([dataOwnerKey, role, teamIds, ownerScope, Array.from(permissions ?? []).sort()]);
  useEffect(() => {
    if (!active) return;
    let revision: string | undefined;
    return subscribeRevision(access, next => {
      if (busy.current) return;
      if (revision !== undefined && next !== revision) latest.current();
      revision = next;
    });
  }, [access, active]);
  const run = async (action: InboxAction, ids: number[]) => {
    if (!active || busy.current || disabled || !ids.length) return false;
    const token = session.start();
    busy.current = true;
    setPending(true);
    setError("");
    try {
      await notificationsApi.manage(action, ids);
      if (!session.isCurrent(token)) return false;
      latest.current(action);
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
