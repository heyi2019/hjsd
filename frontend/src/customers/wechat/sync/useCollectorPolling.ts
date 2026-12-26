import { useCallback, useEffect } from "react";
import { collectorBridge, type CollectorJob } from "../../../shared/api/wechatCollector.api";

import { useCollectorSession } from "./useCollectorSession";

export function useCollectorPolling(collector: ReturnType<typeof useCollectorSession>) {
  const {
    session, account, setSessions, job, setJob, autoEnabled, recovering, setRecovering, setPollError,
    waiting, action, generation, notified, onCompleteRef, command
  } = collector;
  const poll = useCallback(async () => {
    const version = generation.current();
    try {
      const current = await command<CollectorJob>(session, "job");
      if (!generation.isCurrent(version)) return;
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
      if (generation.isCurrent(version)) setPollError(collectorBridge.isOffline?.(error)
        ? "ERP 暂时不可用，正在自动重连。" : "无法获取同步进度，请检查本机助手连接。");
    }
  }, [session, command, account]);
  useEffect(() => {
    if (!session || recovering || waiting) return;
    if (!job || (!autoEnabled && !["RUNNING", "WAITING_CONFIRMATION"].includes(job.status))) return;
    const timer = window.setTimeout(() => void poll(), 1500);
    return () => window.clearTimeout(timer);
  }, [session, job, poll, autoEnabled, recovering, waiting]);
  useEffect(() => {
    if (!session || recovering || waiting || autoEnabled || (job && ["RUNNING", "WAITING_CONFIRMATION"].includes(job.status))) return;
    const timer = window.setTimeout(() => void poll(), 10_000);
    return () => window.clearTimeout(timer);
  }, [session, job, poll, autoEnabled, recovering, waiting]);
  useEffect(() => {
    if (!session || !recovering || action.pending) return;
    let stopped = false;
    let timer: number;
    let delay = 1500;
    const retry = async () => {
      await poll();
      if (!stopped) {
        delay = Math.min(delay * 2, 15000);
        timer = window.setTimeout(retry, delay);
      }
    };
    timer = window.setTimeout(retry, delay);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [session, recovering, poll, action.pending]);
  return { poll };
}
