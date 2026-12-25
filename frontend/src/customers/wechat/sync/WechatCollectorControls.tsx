import { CompactPanelHeading } from "@/shared/ui/CompactPanelHeading";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { HelpHint, PermissionButton, PermissionGate } from "@/shared/ui";
import { Alert, Checkbox, Space, Typography } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { collectorBridge, type CollectorJob, type CollectorSession } from "../../../shared/api/wechatCollector.api";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { WechatSessionPicker } from "./WechatSessionPicker";
import "./WechatCollectorControls.css";
import { WechatCollectorDownloads } from "./WechatCollectorDownloads";

type CollectorAccount = { wxid: string; display_name?: string };
export type CollectorSenderNames = { account: string; names: Map<string, string> };
export type CollectorSenderLookup = { account: string; senders: string[] };
const insecureOrigin = window.location.protocol === "http:"
  && !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
const SESSION_LIMIT_KEY = "wechatCollector.sessionLimit";
const SESSION_LIMITS = ["100", "200", "500", "1000", "all"];

export function WechatCollectorControls({ onComplete, onSenderNamesChange, senderLookup, onSession }: { onSession?: (session: string) => void; onComplete: () => void; onSenderNamesChange?: (value: CollectorSenderNames | null) => void; senderLookup?: CollectorSenderLookup | null }) {
  const sessionLimitId = useId();
  const autoIntervalId = useId();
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
  const launchWait = useRef<AbortController | null>(null);
  const notified = useRef(false);
  const onCompleteRef = useRef(onComplete); onCompleteRef.current = onComplete;
  useEffect(() => {
    if (!onSenderNamesChange) return;
    const currentAccount = senderLookup?.account || account;
    if (!session || !currentAccount) { onSenderNamesChange(null); return; }
    const names = new Map(currentAccount === account ? sessions.filter((item) => item.display_name && !item.is_group).map((item) => [item.username, item.display_name]) : []);
    const self = accounts.find((item) => item.wxid === currentAccount);
    const username = /^((?:wxid_)[A-Za-z0-9]+)_[0-9a-fA-F]{4}$/.exec(currentAccount)?.[1];
    if (username && self?.display_name) names.set(username, self.display_name);
    if (resolvedNames?.account === currentAccount) for (const [sender, name] of resolvedNames.names) names.set(sender, name);
    onSenderNamesChange({ account: currentAccount, names });
  }, [session, account, accounts, sessions, senderLookup, resolvedNames, onSenderNamesChange]);
  const activeSession = useRef("");
  activeSession.current = session;
  const command = useCallback(async <T,>(token: string, name: string, data?: object): Promise<T> => {
    const version = generation.current();
    try {
      return data === undefined ? await collectorBridge.command<T>(token, name) : await collectorBridge.command<T>(token, name, data);
    } catch (error) {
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
  useEffect(() => {
    if (!session || !senderLookup?.senders.length || !accounts.some((item) => item.wxid === senderLookup.account)) return;
    let current = true;
    void command<{ names: Record<string, string> }>(session, "sender_names", senderLookup).then((result) => {
      if (current && result.names && typeof result.names === "object") setResolvedNames({ account: senderLookup.account, names: new Map(Object.entries(result.names)) });
    }).catch(() => {});
    return () => { current = false; };
  }, [session, accounts, senderLookup, command]);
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
  const read = async () => {
    const version = generation.current();
    await action.run(async () => {
      let result: { sessions: CollectorSession[]; unsupported_count?: number };
      try {
        result = await command(session, "sessions", sessionLimit === "all" ? { account } : { account, limit: Number(sessionLimit) });
      } catch (error) {
        if (sessionLimit !== "all" && error instanceof Error && error.message === "不支持的操作") throw new Error("当前助手版本不支持按数量读取，请更新微信助手后重试。");
        throw error;
      }
      if (!generation.isCurrent(version)) return;
      setHasRead(true);
      setSessions(result.sessions.filter((item) => {
        const id = item.username.toLowerCase();
        return !id.startsWith("gh_") && !["brandsessionholder", "brandservicesessionholder", "@placeholder_foldgroup", "filehelper", "weixin", "fmessage", "newsapp", "medianote", "floatbottle", "qmessage", "tmessage", "qqmail", "mphelper", "cmb4008205555"].includes(id);
      })); setUnsupportedGroups(result.unsupported_count ?? 0); setSelected([]); setScopeMessage("");
    });
  };
  const restoreScope = async () => {
    const version = generation.current();
    await action.run(async () => {
      const result = await command<{ chats: string[]; remaining: number }>(session, "restore_scope");
      if (!generation.isCurrent(version)) return;
      const chats = result.chats.filter((chat) => !chat.startsWith("gh_"));
      setSelected(chats); setScopeMessage(chats.length === result.chats.length ? `已恢复 ${chats.length} 个会话，其中 ${result.remaining} 个未完成；请核对后同步。` : `已恢复 ${chats.length} 个业务会话，公众号已排除；请核对后同步。`);
    });
  };
  const initialize = async () => {
    const version = generation.current();
    await action.run(async () => {
      await command(session, "init_keys", { account });
      if (generation.isCurrent(version)) { notified.current = false; setPollError(""); setJob({ status: "RUNNING", message: "正在初始化微信连接" }); }
    });
  };
  const start = async () => {
    const version = generation.current();
    await action.run(async () => {
      await command(session, "sync", { account, chats: selected, since, incremental });
      if (generation.isCurrent(version)) { notified.current = false; setPollError(""); setJob({ status: "RUNNING", message: "正在同步" }); }
    });
  };
  const toggleAuto = async () => {
    const version = generation.current();
    await action.run(async () => {
      if (autoEnabled) {
        await command(session, "auto_stop");
        if (generation.isCurrent(version)) setAutoEnabled(false);
      } else {
        await command(session, "auto_start", { account, chats: selected, since, incremental, minutes: autoMinutes });
        if (generation.isCurrent(version)) { setAutoEnabled(true); setJob({ status: "IDLE", message: "自动同步已开启，首次同步将在一个间隔后执行" }); }
      }
    });
  };
  const respond = async (confirmed: boolean) => {
    const confirmation = job?.confirmation;
    if (!confirmation) return;
    const version = generation.current();
    await action.run(async () => { await command(session, "confirm_attachment", { id: confirmation.id, confirmed }); if (generation.isCurrent(version)) setJob({ status: "RUNNING", message: "正在同步" }); });
  };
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
  const running = job?.status === "RUNNING" || job?.status === "WAITING_CONFIRMATION";
  const selectedIds = new Set(selected);
  const chosen = sessions.filter((item) => selectedIds.has(item.username));
  const groups = chosen.filter((item) => item.is_group).length;
  const unknown = selected.length - chosen.length;
  const latestSync = sessions.reduce((latest, row) => {
    const time = row.synced_until ? Date.parse(row.synced_until) : NaN;
    return time > latest ? time : latest;
  }, 0);
  const locked = running || autoEnabled || action.pending;

  const connectButton = <PermissionButton type={session ? "default" : "primary"} permission="wechat.manage" onClick={() => void connect()} loading={action.pending} disabled={insecureOrigin || (running && !recovering) || availability === "checking"}>连接微信</PermissionButton>;
  return <section aria-label="本机微信采集" className="ui-stack wc-collector">
    {insecureOrigin && <Alert type="warning" showIcon message="连接微信需要 HTTPS。请使用公司提供的安全网址打开 ERP，无需重装助手。" />}
    <div className="wc-heading"><CompactPanelHeading>微信助手</CompactPanelHeading><Space wrap>{session && connectButton}<WechatCollectorDownloads key={session} currentVersion={collectorVersion}
      blocked={running || autoEnabled || action.pending} onUpdate={canUpdate && session ? async (target) => {
        const result = await command<{ queued: boolean }>(session, "update", { version: target });
        if (!result?.queued) throw new Error("助手未接受更新，请手动下载。");
      } : undefined} /><HelpHint label="连接微信" text={<Typography.Text className={session && !recovering ? "wc-connected" : undefined}>{recovering ? "正在自动重连" : session ? "助手已连接" : availability === "checking" ? "正在检测助手" : "助手未连接"}</Typography.Text>}>点击连接微信，首次使用按提示授权。</HelpHint>{session && <Typography.Text type="secondary">{collectorVersion ? `助手版本 ${collectorVersion}` : "助手版本未知"}</Typography.Text>}</Space>
      <button className="wc-fold" type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        {collapsed ? "展开同步面板" : "收起同步面板"}
      </button>
    </div>
    {waiting && !pollError && <Alert type="info" showIcon message="正在打开助手并等待授权；首次使用请在弹出的网页确认。若尚未安装，请选择下载微信助手。" action={<PermissionButton permission="wechat.manage" onClick={cancelConnect}>取消等待</PermissionButton>} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    {connectionFailed && <Alert type="info" showIcon message="无法连接本机助手。若尚未安装，请下载并打开后重试；若已安装，请检查助手是否运行及 ERP 账号是否一致。" />}
    {pollError && <Alert type="error" showIcon message={pollError} action={waiting ? <PermissionButton permission="wechat.manage" onClick={cancelConnect}>取消等待</PermissionButton> : session && <PermissionButton permission="wechat.manage" onClick={() => void poll()}>重试</PermissionButton>} />}
    <div className="wc-workspace" hidden={collapsed}>
    {session && <>
      <div className="wc-account">
      <label>微信账号 <select aria-label="微信账号" value={account} disabled={running || autoEnabled || action.pending} onChange={(event) => { setAccount(event.target.value); setScopeMessage(""); setHasRead(false); setSessions([]); setSelected([]); setUnsupportedGroups(0); }}><option value="">请选择</option>{accounts.map((item) => <option key={item.wxid} value={item.wxid}>{item.display_name ? `${item.display_name}（${item.wxid}）` : item.wxid}</option>)}</select></label>
      <PermissionGate permission="wechat.manage"><HelpHint label="初始化微信" text={<PermissionButton permission="wechat.manage" disabled={!account || running || autoEnabled} loading={action.pending} onClick={() => void initialize()}>初始化微信连接</PermissionButton>}>首次连接或读取失败时可初始化；Mac 请先完全退出微信，再按提示登录；Windows 请保持微信登录。</HelpHint></PermissionGate>
      <div className="wc-limit"><HelpHint label="读取会话数量" text={<label htmlFor={sessionLimitId}>读取会话数量</label>}>按最后聊天时间筛选；选择全部可查看没有当前会话的联系人并按微信标签筛选。修改后需重新读取，不影响已同步记录。</HelpHint> <select id={sessionLimitId} value={sessionLimit} disabled={running || autoEnabled || action.pending} onChange={(event) => { const value = event.target.value; setSessionLimit(value); try { localStorage.setItem(SESSION_LIMIT_KEY, value); } catch { /* 浏览器禁用存储时仍可使用当次选择 */ } }}><option value="100">最近 100 个</option><option value="200">最近 200 个</option><option value="500">最近 500 个</option><option value="1000">最近 1000 个</option><option value="all">全部联系人和会话</option></select></div><PermissionButton permission="wechat.manage" disabled={!account || running || autoEnabled} loading={action.pending} onClick={() => void read()}>读取微信会话</PermissionButton>
      {sessions.length > 0 && <PermissionButton permission="wechat.manage" type="link" disabled={locked}
        onClick={() => void restoreScope()}>恢复未完成范围</PermissionButton>}
      </div>
      {unsupportedGroups > 0 && <Alert type="warning" showIcon message={`${unsupportedGroups} 个企业微信群暂不支持读取，已从会话列表排除。`} />}
      {sessions.length > 0 && <div className="wc-overview">
        <strong>本机会话 · {sessions.length}</strong>
        <span>{latestSync ? `本次列表最近同步至 ${dayjs(latestSync).format("YYYY-MM-DD HH:mm:ss")}`
          : sessions.every((item) => item.last_timestamp === undefined) ? "请升级至助手 0.1.8 并重新读取，查看聊天和同步时间"
          : sessions.some((item) => item.synced_until !== undefined) ? "本次列表暂无本机同步记录" : "本机同步进度暂不可用"}</span>
      </div>}
      {scopeMessage && <Alert type="info" message={scopeMessage} />}
    </>}
      <div className="wc-layout">
        {sessions.length > 0 ? <WechatSessionPicker sessions={sessions} selected={selected} locked={locked}
          onChange={(ids) => { setSelected(ids); setScopeMessage(""); }} /> :
          <div className="wc-picker">
            <div className="wc-empty-title"><CompactPanelHeading><HelpHint label="本机会话" text="本机会话">连接后可按私聊、群聊和同步状态筛选。</HelpHint></CompactPanelHeading><span>{!session ? "等待连接" : autoEnabled ? "自动同步中" : hasRead ? "已读取" : "等待读取"}</span></div>
            <div className="wc-empty">
              <svg width="68" height="68" viewBox="0 0 68 68" aria-hidden="true" fill="none">
                <rect width="68" height="68" rx="22" fill="var(--wc-success-fill)"/>
                <path d="M23 45l-8 4 2-9a17 15 0 1 1 6 5" fill="var(--color-success)"/>
                <circle cx="26" cy="29" r="2" fill="var(--color-antd-bg-container)"/><circle cx="37" cy="29" r="2" fill="var(--color-antd-bg-container)"/>
                <path d="M48 51l7 3-2-7a13 11 0 1 0-5 4" fill="var(--color-antd-bg-container)" stroke="var(--color-success)" strokeWidth="2"/>
                <path d="M38 41h9" stroke="var(--color-success)" strokeWidth="2" strokeLinecap="round"/>
              </svg>
              <strong>{!session ? "连接微信，选择业务会话" : autoEnabled ? "正在按原有范围自动同步" : hasRead ? "没有可读取的业务会话" : "读取微信会话"}</strong>
              <span>{!session ? "勾选要同步的会话后再同步。" : autoEnabled ? "停止自动同步后可重新读取会话。" : hasRead ? "请调整读取数量或切换微信账号后重试。" : "请在上方确认微信账号和读取数量，再点击读取微信会话。"}</span>
              {!session && connectButton}
            </div>
            <div className="wc-empty-footer">仅同步你选中的业务会话，已同步的记录可在下方查看。</div>
          </div>}
        <div className="wc-settings">
          <CompactPanelHeading>同步设置</CompactPanelHeading>
          {(!autoEnabled || sessions.length > 0) && <>
            <div className="wc-summary" aria-live="polite">
              已选 <b>{selected.length}</b> 个会话
              <div>私聊 {chosen.length - groups} 个　群聊 {groups} 个{unknown > 0 && `　未读取 ${unknown} 个`}</div>
            </div>
            <label>首次同步起始日期
              <input aria-label="同步起始日期" type="date" value={since} disabled={locked} onChange={(event) => setSince(event.target.value)} />
            </label>
            <Checkbox checked={incremental} disabled={locked} onChange={(event) => setIncremental(event.target.checked)}>从上次进度续传</Checkbox>
          </>}
          <div><HelpHint label="自动同步" text={<label htmlFor={autoIntervalId}>自动同步间隔（分钟）</label>}>助手运行期间生效，关闭后需重新开启。</HelpHint>
            <input id={autoIntervalId} aria-label="自动同步间隔" type="number" min={1} max={1440} value={autoMinutes}
              disabled={locked} onChange={(event) => setAutoMinutes(Number(event.target.value))} />
          </div>
          <PermissionButton permission="wechat.manage" loading={action.pending}
            disabled={!session || (!autoEnabled && (running || !selected.length || !incremental || !since || autoMinutes < 1 || autoMinutes > 1440 || !Number.isInteger(autoMinutes)))}
            onClick={() => void toggleAuto()}>{autoEnabled ? "停止自动同步" : "开启自动同步"}</PermissionButton>
          {(!autoEnabled || sessions.length > 0) && <>
            <PermissionButton permission="wechat.manage" type="primary"
              disabled={!session || !selected.length || !since || running || autoEnabled} loading={action.pending}
              onClick={() => void start()}>同步选中会话（{selected.length}）</PermissionButton>
            <small>仅选择业务私信和已成单交易群</small>
          </>}
        </div>
      </div>
    </div>
    {session && <>
      {job && <Alert type={job.status === "FAILED" || job.status === "PARTIAL" ? "warning" : "info"} message={job.message} />}
      {job?.confirmation && <div><Typography.Text>会话 {job.confirmation.chat} 的附件 {job.confirmation.filename} 仅按文件信息匹配，请确认归属。</Typography.Text><Space><PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void respond(true)}>确认上传</PermissionButton><PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void respond(false)}>不上传</PermissionButton></Space></div>}
    </>}
  </section>;
}
