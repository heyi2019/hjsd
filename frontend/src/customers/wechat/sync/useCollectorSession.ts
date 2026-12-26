import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import dayjs from "dayjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { collectorBridge, type CollectorJob, type CollectorSession } from "../../../shared/api/wechatCollector.api";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";

export type CollectorAccount = { wxid: string; display_name?: string };
export type CollectorSenderNames = { account: string; names: Map<string, string> };
export type CollectorSenderLookup = { account: string; senders: string[] };
export const insecureOrigin = window.location.protocol === "http:"
  && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
export const SESSION_LIMIT_KEY = "wechatCollector.sessionLimit";
const SESSION_LIMITS = ["100", "200", "500", "1000", "all"];

export function useCollectorSession(onComplete: () => void, onSession?: (session: string) => void) {
  const [session, setSession] = useState("");
  useEffect(() => {
    onSession?.(session);
    return () => onSession?.("");
  }, [session, onSession]);
  const [canUpdate, setCanUpdate] = useState(false);
  const [collectorVersion, setCollectorVersion] = useState("");
  const [accounts, setAccounts] = useState<CollectorAccount[]>([]);
  const [account, setAccount] = useState("");
  const [collapsed, setCollapsed] = useState(false);
  const [hasRead, setHasRead] = useState(false);
  const [sessions, setSessions] = useState<CollectorSession[]>([]);
  const [unsupportedGroups, setUnsupportedGroups] = useState(0);
  const [resolvedNames, setResolvedNames] = useState<CollectorSenderNames | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [sessionLimit, setSessionLimit] = useState(() => {
    try { const saved = localStorage.getItem(SESSION_LIMIT_KEY); return saved && SESSION_LIMITS.includes(saved) ? saved : "100"; }
    catch { return "100"; }
  });
  const [since, setSince] = useState(() => dayjs().subtract(6, "day").format("YYYY-MM-DD"));
  const [incremental, setIncremental] = useState(true);
  const [job, setJob] = useState<CollectorJob | null>(null);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoMinutes, setAutoMinutes] = useState(15);
  const [recovering, setRecovering] = useState(false);
  const [pollError, setPollError] = useState("");
  const [scopeMessage, setScopeMessage] = useState("");
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [availability, setAvailability] = useState<"checking" | "available" | "unavailable">("checking");
  const [waiting, setWaiting] = useState(false);
  const action = useAsyncAction();
  const generation = useLatestRequest();
  const progress = useLatestRequest();
  const launchWait = useRef<AbortController | null>(null);
  const notified = useRef(false);
  const onCompleteRef = useRef(onComplete); onCompleteRef.current = onComplete;
  const activeSession = useRef("");
  activeSession.current = session;
  const command = useCallback(async <T,>(token: string, name: string, data?: object): Promise<T> => {
    const version = generation.current();
    // 新任务开始后，旧进度和旧连接错误均不能再影响界面。
    if (["init_keys", "sync", "auto_start", "auto_stop", "confirm_attachment"].includes(name)) {
      progress.invalidate();
    }
    const request = progress.current();
    try {
      return data === undefined ? await collectorBridge.command<T>(token, name) : await collectorBridge.command<T>(token, name, data);
    } catch (error) {
      if (name === "job" && !progress.isCurrent(request)) throw error;
      if (token === activeSession.current && generation.isCurrent(version) && (collectorBridge.isOffline?.(error) || (name === "job" && collectorBridge.isUnavailable(error) && !collectorBridge.isExpired?.(error)))) {
        setRecovering(true);
        throw error;
      }
      if (collectorBridge.isUnavailable(error) && generation.isCurrent(version)) {
        setRecovering(false);
        generation.invalidate();
        launchWait.current?.abort(); launchWait.current = null;
        setSession(""); setCollectorVersion(""); setAccounts([]); setAccount(""); setHasRead(false); setSessions([]); setSelected([]); setUnsupportedGroups(0);
        setAutoEnabled(false); setJob(null); setWaiting(false);
        setAvailability("unavailable"); setConnectionFailed(!collectorBridge.isExpired?.(error)); setPollError("");
        if (collectorBridge.isExpired?.(error)) { setPollError((error as Error).message); throw error; }
        throw new Error("助手连接已断开，请重新点击“连接微信”。");
      }
      throw error;
    }
  }, []);
  return {
    session, setSession, canUpdate, setCanUpdate, collectorVersion, setCollectorVersion, accounts,
    setAccounts, account, setAccount, collapsed, setCollapsed, hasRead, setHasRead, sessions,
    setSessions, unsupportedGroups, setUnsupportedGroups, resolvedNames, setResolvedNames, selected,
    setSelected, sessionLimit, setSessionLimit, since, setSince, incremental, setIncremental, job,
    setJob, autoEnabled, setAutoEnabled, autoMinutes, setAutoMinutes, recovering, setRecovering,
    pollError, setPollError, scopeMessage, setScopeMessage, connectionFailed, setConnectionFailed,
    availability, setAvailability, waiting, setWaiting, action, generation, progress, launchWait, notified,
    onCompleteRef, command
  };
}
