import { useCallback, useEffect, useRef, useState } from "react";
import { collectorBridge, type CollectorJob } from "../../../shared/api/wechatCollector.api";

import { useCollectorSession } from "./useCollectorSession";

export function useCollectorPolling(collector: ReturnType<typeof useCollectorSession>) {
  const {
    session, account, setSessions, job, setJob, autoEnabled, recovering, setRecovering, setPollError,
    waiting, action, generation, progress, notified, onCompleteRef, command
  } = collector;
  const pending = useRef<number | null>(null);
  const [failures, setFailures] = useState(0);
  const poll = useCallback(async () => {
    if (!session || action.isPending() || (pending.current !== null && progress.isCurrent(pending.current))) return;
    const request = progress.start();
    pending.current = request;
    const version = generation.current();
    try {
      const current = await command<CollectorJob>(session, "job");
      if (!generation.isCurrent(version) || !progress.isCurrent(request)) return;
      setFailures(0);
      setRecovering(false); setJob(current); setPollError("");
      if (["RUNNING", "WAITING_CONFIRMATION"].includes(current.status)) notified.current = false;
      if (["COMPLETE", "PARTIAL", "FAILED"].includes(current.status) && !notified.current) {
        const times = current.sync_times;
        if (times && current.account === account) {
          setSessions((rows) => rows.map((row) => Object.prototype.hasOwnProperty.call(times, row.username)
            ? { ...row, synced_until: times[row.username] } : row));
        }
        notified.current = true;
        onCompleteRef.current();
      }
    } catch (error) {
      if (!generation.isCurrent(version) || !progress.isCurrent(request)) return;
      setFailures(count => count + 1);
      setPollError(collectorBridge.isOffline?.(error)
        ? "ERP 暂时不可用，正在自动重连。" : "无法获取同步进度，将自动重试。");
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [session, command, account, action.isPending, generation, progress]);
  useEffect(() => {
    if (!session || waiting || action.pending) return;
    const active = autoEnabled || job?.status === "RUNNING" || job?.status === "WAITING_CONFIRMATION";
    const delay = failures || recovering
      ? Math.min(1500 * 2 ** Math.max(0, failures - 1), 15000)
      : active ? 1500 : 10000;
    const timer = window.setTimeout(() => void poll(), delay);
    return () => window.clearTimeout(timer);
  }, [session, job, poll, autoEnabled, recovering, waiting, action.pending, failures]);
  return { poll };
}
