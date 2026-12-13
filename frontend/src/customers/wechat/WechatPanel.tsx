import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { HelpHint, DataTable, PermissionButton, Select } from "@/shared/ui";
import { Alert, Checkbox, DatePicker, Input, Modal, Space, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import dayjs from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { customersApi, type CustomerOption } from "../../shared/api/customers.api";
import { downloadBlob } from "../../shared/api/download";
import { normalizeError } from "../../shared/api/client";
import { optionSetsApi } from "../../shared/api/options.api";
import type { OptionItem } from "../../shared/api/types/common";
import { wechatApi, type RecognitionSettings, type WechatBusinessRule, type WechatBusinessType, type WechatIntention, type WechatConversation, type WechatFollowupState, type WechatMessage } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useLatestRequest, useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSession } from "../../shared/state/session";
import { WechatAnalysisPanel } from "./WechatAnalysisPanel";
import { WechatMedia } from "./WechatMedia";
import { WechatBatchAnalysis } from "./WechatBatchAnalysis";
import { WechatSyncHistory } from "./WechatSyncHistory";
import { WechatFollowupPanel } from "./WechatFollowupPanel";
import { collectorBridge } from "../../shared/api/wechatCollector.api";
import { WechatCollectorControls } from "./WechatCollectorControls";
import { useWechatSenderNames } from "./useWechatSenderNames";
import "@h5/customers/H5WechatRecords.css";
import "./WechatPanel.css";

type Props = { active?: boolean; initialCustomerId?: number };
const BUSINESS_LABELS: Record<WechatBusinessType, string> = { BUY: "买号", SELL: "卖号", CONSIGN: "代挂", COOP: "合作", OTHER: "其他" };
const INTENTION_LABELS: Record<WechatIntention, string> = { HIGH: "高意向", MEDIUM: "中意向", LOW: "低意向", UNKNOWN: "待确认" };
export function WechatPanel({ active = true, initialCustomerId }: Props) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const settingsRequest = useRecoverableQuery(active);
  const [businessRules, setBusinessRules] = useState<WechatBusinessRule[] | null>(null);
  const [rulesError, setRulesError] = useState("");
  const rulesRequest = useRecoverableQuery(active);
  const [followupStatuses, setFollowupStatuses] = useState<OptionItem[] | null>(null);
  const [followupStatusError, setFollowupStatusError] = useState("");
  const followupStatusRequest = useRecoverableQuery(active);
  const followupPendingRef = useRef(false);
  const [followupPending, setFollowupPendingState] = useState(false);
  const setFollowupPending = useCallback((value: boolean) => { followupPendingRef.current = value; setFollowupPendingState(value); }, []);
  const [selectedConversations, setSelectedConversations] = useState<number[]>([]);
  const [keywordInput, setKeywordInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [messageKeywordInput, setMessageKeywordInput] = useState("");
  const [messageKeyword, setMessageKeyword] = useState("");
  const [messagePeriod, setMessagePeriod] = useState<[string, string] | null>(null);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [ownerId, setOwnerId] = useState<number | undefined>();
  const [customerId, setCustomerId] = useState<number | undefined>(initialCustomerId);
  const [filterCustomers, setFilterCustomers] = useState<CustomerOption[]>([]);
  const [filterCustomerError, setFilterCustomerError] = useState("");
  const filterCustomerRequest = useLatestRequest();
  const { employees, error: employeesError } = useEmployeeOptions(active);
  const [kind, setKind] = useState<"PRIVATE" | "GROUP" | undefined>();
  const [linked, setLinked] = useState<boolean | undefined>();
  const [businessType, setBusinessType] = useState<WechatBusinessType | undefined>();
  const [intention, setIntention] = useState<WechatIntention | undefined>();
  const [followupState, setFollowupState] = useState<WechatFollowupState | undefined>();
  const [followupStatus, setFollowupStatus] = useState<string | undefined>();
  const [rows, setRows] = useState<WechatConversation[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState<WechatConversation | null>(null);
  const [chatFullscreen, setChatFullscreen] = useState(false);
  const [recognition, setRecognition] = useState<RecognitionSettings | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [messages, setMessages] = useState<WechatMessage[]>([]);
  const { senderLookup, setSenderNames, displaySender } = useWechatSenderNames(target, messages);
  const [messageTotal, setMessageTotal] = useState(0);
  const [messagePage, setMessagePage] = useState(1);
  const [messageSize, setMessageSize] = useState(100);
  const [messageError, setMessageError] = useState("");
  const [options, setOptions] = useState<CustomerOption[]>([]);
  const [knownCustomers, setKnownCustomers] = useState<CustomerOption[]>([]);
  const [customerIds, setCustomerIds] = useState<number[]>([]);
  const [customerError, setCustomerError] = useState("");
  const [messageLoading, setMessageLoading] = useState(false);
  const filters = useMemo(() => ({
    ...(keyword ? { keyword } : {}),
    ...(messageKeyword ? { message_keyword: messageKeyword } : {}),
    ...(messagePeriod ? { last_message_from: Date.parse(`${messagePeriod[0]}T00:00:00+08:00`) / 1000, last_message_to: Date.parse(`${messagePeriod[1]}T23:59:59+08:00`) / 1000 } : {}),
    ...(kind ? { kind } : {}), ...(linked === undefined ? {} : { linked }),
    ...(ownerId === undefined ? {} : { owner_id: ownerId }), ...(customerId === undefined ? {} : { customer_id: customerId }),
    ...(businessType ? { business_type: businessType } : {}), ...(intention ? { intention } : {}),
    ...(followupState ? { followup_state: followupState } : {}), ...(followupStatus ? { followup_status: followupStatus } : {}),
  }), [keyword, messageKeyword, messagePeriod, kind, linked, ownerId, customerId, businessType, intention, followupState, followupStatus]);
  const listRequest = useRecoverableQuery(active);
  const selectionSession = useRequestSession(JSON.stringify([active, filters]));
  const selectionAction = useAsyncAction();
  const detailSession = useRequestSession(target?.id ?? null);
  // 消息翻页只替换聊天请求，保留同一会话的关联保存和导出操作。
  const messageRequest = useRequestSession(target?.id ?? null);
  const optionsRequest = useLatestRequest();
  const knownCustomersRequest = useLatestRequest();
  const action = useAsyncAction();
  const [assistantSession, setAssistantSession] = useState("");
  const replyAction = useAsyncAction();
  const openReply = () => {
    if (!target?.can_manage || !assistantSession) return;
    const token = detailSession.current();
    void replyAction.run(async () => {
      try {
        const result = await collectorBridge.command<{ queued: boolean }>(assistantSession, "open_reply", { conversation_id: target.id });
        if (!result?.queued) throw new Error("助手未响应");
      } catch {
        if (detailSession.isCurrent(token)) throw new Error("未能打开 AI 小窗，请更新微信助手并重新连接。");
      }
    });
  };
  const exportAction = useAsyncAction();

  const load = useCallback(async () => {
    const token = listRequest.start(); setLoading(true); setError("");
    try { const data = await wechatApi.list({ limit: pageSize, offset: (page - 1) * pageSize, ...filters }); if (listRequest.isCurrent(token)) { setRows(data.items); setTotal(data.total); } }
    catch (err) {
      listRequest.onFailure(token, err, load);
      if (listRequest.isCurrent(token)) { setRows([]); setTotal(0); setError(normalizeError(err).message); }
    }
    finally { if (listRequest.isCurrent(token)) setLoading(false); }
  }, [listRequest, page, pageSize, filters]);
  useEffect(() => { if (active) void load(); else listRequest.invalidate(); }, [active, load, listRequest]);
  const loadMessages = useCallback(() => {
    if (!target) return;
    const token = messageRequest.start(); setMessageLoading(true); setMessageError(""); setMessages([]);
    void wechatApi.messages(target.id, { limit: messageSize, offset: (messagePage - 1) * messageSize, order: "desc" }).then((data) => {
      if (messageRequest.isCurrent(token)) { setMessages(data.items); setMessageTotal(data.total); }
    }).catch((err: unknown) => { if (messageRequest.isCurrent(token)) setMessageError(normalizeError(err).message); })
      .finally(() => { if (messageRequest.isCurrent(token)) setMessageLoading(false); });
  }, [messageRequest, target?.id, messagePage, messageSize]);
  useEffect(() => { loadMessages(); }, [loadMessages]);
  const selectFiltered = async () => {
    const token = selectionSession.current();
    await selectionAction.run(async () => {
      const selected: number[] = []; const seen = new Set<number>(); let offset = 0; let total: number | undefined;
      do {
        const data = await wechatApi.list({ limit: 500, offset, ...filters });
        if (!selectionSession.isCurrent(token)) return;
        if ((total !== undefined && total !== data.total) || (!data.items.length && offset < data.total)) throw new Error("会话列表已变化，请重新选择");
        total = data.total;
        for (const item of data.items) {
          if (seen.has(item.id)) throw new Error("会话列表已变化，请重新选择");
          seen.add(item.id);
          if (item.can_manage) selected.push(item.id);
          if (selected.length > 1000) throw new Error("单次最多选择 1000 个可维护会话，请缩小筛选范围");
        }
        offset += data.items.length;
      } while (total !== undefined && offset < total);
      if (selectionSession.isCurrent(token)) setSelectedConversations(selected);
    });
  };
  const loadSettings = useCallback(async () => {
    const token = settingsRequest.start(); setSettingsError("");
    try {
      const [recognitionSettings, autoSettings] = await Promise.all([wechatApi.recognitionSettings(), wechatApi.autoSettings()]);
      if (settingsRequest.isCurrent(token)) { setRecognition(recognitionSettings); setAutoEnabled(autoSettings.auto_enabled); }
    } catch (err) {
      settingsRequest.onFailure(token, err, loadSettings);
      if (settingsRequest.isCurrent(token)) { setRecognition(null); setAutoEnabled(false); setSettingsError(normalizeError(err).message); }
    }
  }, [settingsRequest]);
  useEffect(() => { if (active) void loadSettings(); else settingsRequest.invalidate(); }, [active, loadSettings, settingsRequest]);
  const loadRules = useCallback(async () => {
    const token = rulesRequest.start(); setRulesError("");
    try { const result = await wechatApi.leadRules(); if (rulesRequest.isCurrent(token)) setBusinessRules(result.business_types); }
    catch (err) {
      rulesRequest.onFailure(token, err, loadRules);
      if (rulesRequest.isCurrent(token)) { setBusinessRules(null); setRulesError(normalizeError(err).message); }
    }
  }, [rulesRequest]);
  useEffect(() => { if (active) void loadRules(); else rulesRequest.invalidate(); }, [active, loadRules, rulesRequest]);
  const loadFollowupStatuses = useCallback(async () => {
    const token = followupStatusRequest.start(); setFollowupStatusError("");
    try { const result = await optionSetsApi.get("WECHAT_FOLLOWUP_STATUS"); if (followupStatusRequest.isCurrent(token)) setFollowupStatuses(result.options ?? []); }
    catch (err) {
      followupStatusRequest.onFailure(token, err, loadFollowupStatuses);
      if (followupStatusRequest.isCurrent(token)) { setFollowupStatuses(null); setFollowupStatusError(normalizeError(err).message); }
    }
  }, [followupStatusRequest]);
  useEffect(() => { if (active) void loadFollowupStatuses(); else followupStatusRequest.invalidate(); }, [active, loadFollowupStatuses, followupStatusRequest]);
  const refreshFollowupStatuses = useCallback(async () => { if (active) await loadFollowupStatuses(); }, [active, loadFollowupStatuses]);
  useReferenceRefresh("optionSets", refreshFollowupStatuses);
  const searchCustomers = async (keyword: string) => {
    const token = optionsRequest.start(); setCustomerError(""); setOptions([]);
    try { const result = await customersApi.options(keyword); if (optionsRequest.isCurrent(token)) { setOptions(result); setKnownCustomers((current) => [...new Map([...current, ...result].map((item) => [item.id, item])).values()]); } }
    catch (err) { if (optionsRequest.isCurrent(token)) setCustomerError(normalizeError(err).message); }
  };
  const searchFilterCustomers = async (value: string) => {
    const token = filterCustomerRequest.start(); setFilterCustomerError(""); setFilterCustomers([]);
    try { const result = await customersApi.options(value); if (filterCustomerRequest.isCurrent(token)) setFilterCustomers(result); }
    catch (err) { if (filterCustomerRequest.isCurrent(token)) setFilterCustomerError(normalizeError(err).message); }
  };
  const open = (row: WechatConversation) => {
    optionsRequest.invalidate(); const token = knownCustomersRequest.start(); action.clearError(); replyAction.clearError(); exportAction.clearError(); setCustomerError(""); setOptions([]); setKnownCustomers([]); setCustomerIds(row.customer_ids); setSelectedIds([]); setMessagePage(1); setMessageTotal(0); setMessages([]); setMessageError(""); setTarget(row);
    if (can("customer.read")) {
      void searchCustomers("");
      void (row.customer_ids.length ? customersApi.optionsByIds(row.customer_ids) : Promise.resolve([])).then((loaded) => {
        if (!knownCustomersRequest.isCurrent(token)) return;
        setKnownCustomers((current) => [...new Map([...current, ...loaded].map((item) => [item.id, item])).values()]);
      }).catch((err: unknown) => { if (knownCustomersRequest.isCurrent(token)) setCustomerError(normalizeError(err).message); });
    }
  };
  const close = () => { if (replyAction.isPending() || action.isPending() || exportAction.isPending() || followupPendingRef.current) return; optionsRequest.invalidate(); knownCustomersRequest.invalidate(); detailSession.invalidate(); messageRequest.invalidate(); setTarget(null); setChatFullscreen(false); };
  const save = async () => {
    if (!target) return;
    const id = target.id; const token = detailSession.current();
    await action.run(async () => { const result = await wechatApi.linkCustomers(id, customerIds, target.customer_ids); if (detailSession.isCurrent(token)) { setTarget({ ...target, customer_ids: result.customer_ids }); await load(); } });
  };

  const exportChat = async () => {
    if (!target) return;
    const id = target.id; const token = detailSession.current();
    await exportAction.run(async () => { const blob = await wechatApi.exportConversation(id); if (detailSession.isCurrent(token)) downloadBlob(blob, `微信聊天-${id}.json`); });
  };
  const exportAnalyses = async () => {
    if (!target) return;
    const id = target.id; const token = detailSession.current();
    await exportAction.run(async () => { const blob = await wechatApi.exportAnalyses(id); if (detailSession.isCurrent(token)) downloadBlob(blob, `微信分析-${id}.json`); });
  };

  const moreFilterCount = [kind, ownerId, customerId, linked, businessType, followupState, followupStatus, messagePeriod].filter((value) => value !== undefined && value !== null).length;

  return <section className="ui-stack" aria-label="AI获客分析">
    {active && can("wechat.read") && can("wechat.manage") && (mobile
      ? <Alert type="info" showIcon message="请在电脑端（PC）连接微信并获取聊天记录，手机端可查看已同步的会话。" />
      : <WechatCollectorControls onSession={setAssistantSession} onComplete={() => void load()} onSenderNamesChange={setSenderNames} senderLookup={senderLookup} />)}
    {settingsError && <Alert type="error" showIcon message={settingsError} action={<PermissionButton permission="wechat.read" onClick={() => void loadSettings()}>重新加载设置</PermissionButton>} />}
    {rulesError && <Alert type="error" showIcon message={`业务分类加载失败：${rulesError}`} action={<PermissionButton permission="wechat.read" onClick={() => void loadRules()}>重新加载分类</PermissionButton>} />}
    {followupStatusError && <Alert type="error" showIcon message={`跟进状态加载失败：${followupStatusError}`} action={<PermissionButton permission="wechat.read" onClick={() => void loadFollowupStatuses()}>重新加载状态</PermissionButton>} />}
    {active && <WechatBatchAnalysis conversationIds={selectedConversations} enabled={autoEnabled} onComplete={() => void load()} />}
    {active && <WechatSyncHistory employees={employees} />}
    <Space wrap>
      <Input aria-label="搜索会话" value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} onPressEnter={() => { setPage(1); setKeyword(keywordInput.trim()); setMessageKeyword(messageKeywordInput.trim()); }} placeholder="搜索会话名称" maxLength={128} />
      <Input aria-label="搜索聊天内容" value={messageKeywordInput} onChange={(event) => setMessageKeywordInput(event.target.value)} onPressEnter={() => { setPage(1); setKeyword(keywordInput.trim()); setMessageKeyword(messageKeywordInput.trim()); }} placeholder="聊天内容关键词" maxLength={128} />
      <PermissionButton permission="wechat.read" onClick={() => { setPage(1); setKeyword(keywordInput.trim()); setMessageKeyword(messageKeywordInput.trim()); }}>搜索会话</PermissionButton>
      <Select aria-label="合作意向" allowClear placeholder="全部意向" value={intention} options={Object.entries(INTENTION_LABELS).map(([value, label]) => ({ value, label }))} onChange={(value) => { setPage(1); setIntention(value as WechatIntention | undefined); }} />
      <PermissionButton permission="wechat.read" aria-expanded={showMoreFilters} onClick={() => setShowMoreFilters((value) => !value)}>{showMoreFilters ? "收起筛选" : "更多筛选"}{moreFilterCount ? `（${moreFilterCount}）` : ""}</PermissionButton>
      <HelpHint label="筛选">关键词包含已完成的语音转写和图片识别文本。AI 判断仅供参考；群聊分析反映会话内容，不能直接认定每位关联客户的意向。跟进筛选默认按会话整体；选择关联客户后按该客户的跟进状态筛选。</HelpHint>
    </Space>
    {showMoreFilters && <Space wrap>
      <Select aria-label="会话类型" allowClear placeholder="全部类型" value={kind} options={[{ value: "PRIVATE", label: "私信" }, { value: "GROUP", label: "交易群" }]} onChange={(value) => { setPage(1); setKind(value as "PRIVATE" | "GROUP" | undefined); }} />
      <Select aria-label="来源员工" allowClear showSearch optionFilterProp="label" placeholder="全部员工" value={ownerId} options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))} onChange={(value) => { setPage(1); setOwnerId(value as number | undefined); }} />
      <Select aria-label="关联客户筛选" allowClear showSearch filterOption={false} placeholder="搜索客户" value={customerId} options={[...(customerId && !filterCustomers.some((customer) => customer.id === customerId) ? [{ value: customerId, label: `客户 #${customerId}` }] : []), ...filterCustomers.map((customer) => ({ value: customer.id, label: `${customer.customer_no} ${customer.display_name}` }))]} onSearch={(value) => void searchFilterCustomers(value)} onFocus={() => void searchFilterCustomers("")} onChange={(value) => { setPage(1); setCustomerId(value as number | undefined); }} />
      <Select aria-label="客户关联状态" allowClear placeholder="全部关联状态" value={linked === undefined ? undefined : linked ? "yes" : "no"} options={[{ value: "yes", label: "已关联" }, { value: "no", label: "待关联" }]} onChange={(value) => { setPage(1); setLinked(value === undefined ? undefined : value === "yes"); }} />
      <Select aria-label="业务类型" allowClear placeholder="全部业务类型" value={businessType} options={businessRules ? businessRules.map((rule) => ({ value: rule.code, label: `${rule.label}${rule.enabled ? "" : "（已停用）"}` })) : Object.entries(BUSINESS_LABELS).map(([value, label]) => ({ value, label }))} onChange={(value) => { setPage(1); setBusinessType(value as WechatBusinessType | undefined); }} />
      <Select aria-label="跟进情况" allowClear placeholder="全部跟进情况" value={followupState} options={[{ value: "UNRECORDED", label: "未记录" }, { value: "UNSET", label: "未设置状态" }, { value: "SET", label: "已设置状态" }]} onChange={(value) => { setPage(1); setFollowupState(value as WechatFollowupState | undefined); if (value !== "SET") setFollowupStatus(undefined); }} />
      <Select aria-label="跟进状态" allowClear placeholder="全部跟进状态" value={followupStatus} disabled={!followupStatuses} options={(followupStatuses ?? []).map((item) => ({ value: item.value, label: `${item.label}${item.disabled ? "（已停用）" : ""}` }))} onChange={(value) => { setPage(1); setFollowupStatus(value as string | undefined); if (value && followupState && followupState !== "SET") setFollowupState(undefined); }} />
      <DatePicker.RangePicker aria-label="最近沟通时间" placeholder={["沟通开始日期", "沟通结束日期"]} format="YYYY-MM-DD" value={messagePeriod ? [dayjs(messagePeriod[0]), dayjs(messagePeriod[1])] : null} onChange={(dates) => { setPage(1); setMessagePeriod(dates?.[0] && dates[1] ? [dates[0].format("YYYY-MM-DD"), dates[1].format("YYYY-MM-DD")] : null); }} />
    </Space>}
    {selectionAction.error && <Alert type="error" showIcon message={selectionAction.error.message} />}
    <Space wrap><PermissionButton permission="wechat.read" loading={selectionAction.pending} onClick={() => void selectFiltered()}>选中筛选结果</PermissionButton><PermissionButton permission="wechat.read" onClick={() => setSelectedConversations([])}>清空选择</PermissionButton><Typography.Text>已选 {selectedConversations.length} 个可维护会话</Typography.Text></Space>
    {Boolean(employeesError) && <Alert type="error" showIcon message="员工目录加载失败" />}
    {filterCustomerError && <Alert type="error" showIcon message={filterCustomerError} />}
    {error && <Alert type="error" showIcon message={error} action={<PermissionButton permission="wechat.read" onClick={() => void load()}>重新加载</PermissionButton>} />}
    <DataTable<WechatConversation> className="wechat-conversation-records" rowKey="id" rows={rows} loading={loading} page={page} pageSize={pageSize} total={total}
      onPageChange={(next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); }} controlledPaging h5Summary={["name", "customers", "intention", "select", "action"]} columns={[
      { title: "选择", key: "select", render: (_, row) => <Checkbox disabled={!row.can_manage} aria-label={`选择会话 ${row.name}`} checked={selectedConversations.includes(row.id)} onChange={(event) => setSelectedConversations((ids) => event.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} /> },
      { title: "会话", dataIndex: "name", className: "wechat-conversation-records__name" },
      { title: "类型", dataIndex: "kind", render: (value: string) => value === "GROUP" ? "交易群" : "私信" },
      { title: "来源账号", dataIndex: "account", className: "ui-col-mobile-hide wechat-conversation-records__account" },
      { title: "客户", key: "customers", render: (_, row) => row.customer_ids.length ? `已关联 ${row.customer_ids.length} 位客户` : "待关联" },
      { title: "最近沟通", key: "last_message_at", className: "ui-col-mobile-hide", render: (_, row) => row.last_message_at != null ? new Date(row.last_message_at * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "无消息" },
      { title: "业务类型", key: "business_type", render: (_, row) => row.latest_analysis ? row.latest_analysis.business_types.map((value) => row.latest_analysis?.business_type_labels?.[value] ?? BUSINESS_LABELS[value] ?? value).join("、") || "待确认" : "待分析" },
      { title: "合作意向", key: "intention", render: (_, row) => row.latest_analysis ? <Space direction="vertical" size={0}><span>{INTENTION_LABELS[row.latest_analysis.intention] ?? row.latest_analysis.intention}</span>{row.latest_analysis.has_new_messages && <Typography.Text type="warning">有新消息待分析</Typography.Text>}{row.latest_analysis.has_updated_recognition && <Typography.Text type="warning">识别结果可能已更新，请核对分析</Typography.Text>}</Space> : "—" },
      { title: "人工跟进状态", key: "followup", render: (_, row) => row.latest_followup ? row.latest_followup.status_label ?? row.latest_followup.status_code ?? "未设置状态" : "未记录" },
      { title: "AI 分析摘要", key: "summary", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="AI 分析摘要">{row.latest_analysis?.summary || "—"}</div> },
      { title: "人工判断", key: "manual_summary", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="人工判断">{row.latest_manual_confirmation ? <Space direction="vertical" size={0}><Typography.Text type="secondary">{row.latest_manual_confirmation.is_latest_analysis ? "最新分析已确认" : "历史人工确认"}</Typography.Text><span>{row.latest_manual_confirmation.summary}</span><Typography.Text type="secondary">{row.latest_manual_confirmation.confirmed_by} · {row.latest_manual_confirmation.confirmed_at.replace("T", " ")}</Typography.Text></Space> : "未确认"}</div> },
      { title: "需求摘要", key: "demand", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="需求摘要">{row.latest_analysis?.demand || (row.latest_analysis ? "待确认" : "—")}</div> },
      { title: "建议跟进", key: "follow_up", className: "ui-col-mobile-hide wechat-conversation-records__text", render: (_, row) => <div className="wechat-conversation-records__text-content" tabIndex={0} aria-label="建议跟进">{row.latest_analysis?.follow_up || (row.latest_analysis ? "待确认" : "—")}</div> },
      { title: "分析时间", key: "analyzed_at", className: "ui-col-mobile-hide", render: (_, row) => row.latest_analysis?.analyzed_at ? new Date(row.latest_analysis.analyzed_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) : "—" },
      { title: "操作", key: "action", render: (_, row) => <PermissionButton permission="wechat.read" onClick={() => open(row)}>查看聊天</PermissionButton> },
    ]} />
    <Modal className={`wechat-chat-dialog${chatFullscreen ? " wechat-chat-dialog--fullscreen" : ""}`} width={chatFullscreen ? "100vw" : 1100} open={Boolean(target)} title={<div className="wechat-chat-dialog__title"><span>{target?.name}</span>{can("wechat.read") && <button type="button" className="wechat-chat-dialog__fullscreen" aria-label={chatFullscreen ? "退出全屏" : "放大到全屏"} title={chatFullscreen ? "退出全屏" : "放大到全屏"} onClick={() => setChatFullscreen((value) => !value)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={chatFullscreen ? "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" : "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"} /></svg></button>}</div>} onCancel={close} footer={<Space><PermissionButton permission="wechat.read" disabled={followupPending} onClick={close}>关闭</PermissionButton>{target?.can_manage && <PermissionButton permission="wechat.manage" type="primary" disabled={followupPending} loading={action.pending} onClick={() => void save()}>保存关联</PermissionButton>}</Space>} destroyOnHidden>
      {action.error && <Alert type="error" showIcon message={action.error.message} />}
      {replyAction.error && <Alert type="error" showIcon message={replyAction.error.message} />}
      {exportAction.error && <Alert type="error" showIcon message={exportAction.error.message} />}
      {customerError && <Alert type="error" showIcon message={customerError} />}
      <div className="wechat-chat-dialog__toolbar"><Space wrap>
        {assistantSession && target?.can_manage && <PermissionButton permission="wechat.manage" loading={replyAction.pending} onClick={openReply}>打开 AI 小窗</PermissionButton>}
        <PermissionButton permission="wechat.export" loading={exportAction.pending} onClick={() => void exportChat()}>导出聊天 JSON</PermissionButton><PermissionButton permission="wechat.export" loading={exportAction.pending} onClick={() => void exportAnalyses()}>导出分析 JSON</PermissionButton><HelpHint label="导出">导出不含附件原文件。</HelpHint></Space>
        <div className="wechat-chat-dialog__customers"><Typography.Text>关联客户</Typography.Text><Select disabled={!target?.can_manage} mode="multiple" aria-label="关联客户" showSearch filterOption={false} value={customerIds} options={[...new Map([...knownCustomers.filter((customer) => customerIds.includes(customer.id)), ...options].map((customer) => [customer.id, customer])).values()].map((customer) => ({ value: customer.id, label: `${customer.customer_no} ${customer.display_name}` }))} onSearch={(value) => void searchCustomers(value)} onChange={(value) => setCustomerIds(value as number[])} /></div>
      </div>
      {messageError && <Alert type="error" showIcon message={messageError} action={<PermissionButton permission="wechat.read" onClick={loadMessages}>重新加载聊天</PermissionButton>} />}
      <Typography.Text type="secondary">最新消息在前</Typography.Text>
      <DataTable<WechatMessage> className="wechat-chat-messages" scroll={{ x: 720, y: 360 }} rowKey="id" loading={messageLoading} rows={messages} page={messagePage} pageSize={messageSize} total={messageTotal}
        onPageChange={(next, size) => { setMessagePage(size === messageSize ? next : 1); setMessageSize(size); }} controlledPaging h5Summary={["sender", "content"]} columns={[
        { title: "选择", key: "select", width: 64, render: (_, row) => <Checkbox aria-label={`选择消息 ${row.id}`} checked={selectedIds.includes(row.id)} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} /> },
        { title: "时间", dataIndex: "sent_at", width: 190, className: "wechat-chat-messages__time", render: (v: number) => new Date(v * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) },
        { title: "发送人", dataIndex: "sender", width: 180, render: displaySender },
        { title: "内容", dataIndex: "content", render: (content: string, row) => <>{content}{(row.kind === "voice" || row.kind === "image") && <WechatMedia key={row.id} message={row} settings={recognition} canManage={Boolean(target?.can_manage)} onRecognitionChanged={() => void load()} />}{(row.kind === "file" || row.kind === "video") && <Typography.Text type="secondary">（附件不保存、不分析）</Typography.Text>}</> },
      ]} />
      {target && <WechatAnalysisPanel key={`analysis-${target.id}`} conversationId={target.id} selectedIds={selectedIds} canManage={target.can_manage} displaySender={displaySender} onConfirmed={() => void load()} />}
      {target && <WechatFollowupPanel key={`followup-${target.id}`} conversationId={target.id} canManage={target.can_manage} canReadCustomers={can("customer.read")} customerIds={target.customer_ids} initialCustomerId={customerId} customers={knownCustomers} statuses={followupStatuses} statusesError={followupStatusError} onReloadStatuses={() => void loadFollowupStatuses()} onPendingChange={setFollowupPending} onSaved={() => void load()} />}
    </Modal>
  </section>;
}
