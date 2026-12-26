import { useEffect } from "react";
import { collectorBridge, type CollectorJob } from "../../../shared/api/wechatCollector.api";

import { useCollectorSession, insecureOrigin, type CollectorAccount } from "./useCollectorSession";

export function useCollectorConnection(collector: ReturnType<typeof useCollectorSession>) {
  const {
    setSession, setCanUpdate, setCollectorVersion, setAccounts, setAccount,
    setHasRead, setSessions, setUnsupportedGroups, setSelected, setJob, setAutoEnabled,
    setAutoMinutes, setRecovering, setPollError, setScopeMessage, setConnectionFailed, availability,
    setAvailability, setWaiting, action, generation, progress, launchWait, command
  } = collector;
  useEffect(() => {
    const controller = new AbortController();
    if (insecureOrigin) {
      setAvailability("unavailable");
      return;
    }
    void collectorBridge.probe(controller.signal).then((available) => {
      if (!controller.signal.aborted) setAvailability(available ? "available" : "unavailable");
    }).catch((error) => {
      if (!controller.signal.aborted) setAvailability(collectorBridge.isOffline?.(error) ? "available" : "unavailable");
    });
    return () => { generation.invalidate(); controller.abort(); launchWait.current?.abort(); };
  }, []);
  const connect = async () => {
    if (action.isPending() || availability === "checking") return;
    const version = generation.start();
    progress.invalidate();
    setConnectionFailed(false);
    const controller = new AbortController();
    launchWait.current = controller;
    const mustLaunch = availability === "unavailable";
    let launchError: unknown;
    if (mustLaunch) {
      setWaiting(true);
      try { collectorBridge.launch(); } catch (error) { launchError = error; }
    }
    await action.run(async () => {
      let token: string;
      try {
        if (launchError) throw launchError;
        if (mustLaunch) await collectorBridge.waitUntilAvailable(controller.signal);
        if (controller.signal.aborted) return;
        try {
          token = await collectorBridge.connect();
        } catch (error) {
          if (!collectorBridge.isOffline?.(error) || !generation.isCurrent(version)) throw error;
          setWaiting(true);
          setPollError("ERP 暂时不可用，正在等待服务恢复。");
          try {
            await collectorBridge.waitUntilAvailable(controller.signal);
            if (controller.signal.aborted || !generation.isCurrent(version)) return;
            token = await collectorBridge.connect();
          } finally {
            if (generation.isCurrent(version)) setPollError("");
          }
        }
        const result = await command<{ accounts: CollectorAccount[] }>(token, "accounts");
        const auto = await command<{ enabled: boolean; minutes: number | null }>(token, "auto_state");
        const current = await command<CollectorJob>(token, "job");
        let collectorVersion = "";
        let supportsUpdate = false;
        try {
          const info = await command<{ version?: unknown; can_update?: boolean }>(token, "version");
          supportsUpdate = info?.can_update === true;
          if (typeof info?.version === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(info.version)) collectorVersion = info.version;
        } catch (error) {
          if (!(error instanceof Error && error.message === "不支持的操作")) throw error;
        }
        if (!generation.isCurrent(version) || controller.signal.aborted) return;
        setRecovering(false); setAvailability("available"); setSession(token); setCanUpdate(supportsUpdate); setCollectorVersion(collectorVersion); setAccounts(result.accounts); setAccount(result.accounts.length === 1 ? result.accounts[0].wxid : "");
        setHasRead(false); setSessions([]); setSelected([]); setUnsupportedGroups(0); setScopeMessage(""); setJob(current.status === "IDLE" && !auto.enabled ? null : current); setAutoEnabled(auto.enabled); setAutoMinutes((minutes) => auto.minutes ?? minutes); setPollError("");
      } catch (error) {
        if (controller.signal.aborted) return;
        if (collectorBridge.isExpired?.(error) || collectorBridge.isOffline?.(error)) {
          if (generation.isCurrent(version) && collectorBridge.isExpired(error)) setAvailability("unavailable");
          throw error;
        }
        if (generation.isCurrent(version)) setConnectionFailed(true);
        if (collectorBridge.isUnavailable(error) || error instanceof TypeError || (error instanceof DOMException && error.name === "AbortError")) {
          if (generation.isCurrent(version)) setAvailability("unavailable");
          throw new Error("助手连接中断，请重新点击“连接微信”。");
        }
        throw error;
      } finally {
        if (generation.isCurrent(version)) { setWaiting(false); launchWait.current = null; }
      }
    });
  };
  const cancelConnect = () => { launchWait.current?.abort(); setWaiting(false); };
  return { connect, cancelConnect };
}
