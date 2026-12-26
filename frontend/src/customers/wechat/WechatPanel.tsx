import "./WechatConversationDesign.css";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { usePartyOptionSearch } from "@/shared/forms/party-input/usePartyOptionSearch";
import { formatWechatTime } from "./wechat-time";
import { CompactPanelHeading } from "@/shared/ui/CompactPanelHeading";
import { GroupedToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { SearchField } from "@/shared/ui/SearchInput";
import { ListFilterToggle } from "@/shared/ui/ListFilterToggle";
import { SearchOutlined, WechatOutlined } from "@ant-design/icons";
import { BUSINESS_LABELS, INTENTION_LABELS, wechatConversationColumns } from "./conversations/WechatConversationColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { FilteredListEmpty } from "@/shared/ui/FilteredListEmpty";
import { ErrorBanner, HelpHint, DataTable, PermissionButton, Select } from "@/shared/ui";
import { Alert, Checkbox, type InputRef, Space, Tabs, Typography } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import dayjs from "dayjs";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { customersApi, type CustomerOption } from "../../shared/api/customers.api";
import { downloadBlob } from "../../shared/api/download";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { optionSetsApi } from "../../shared/api/options.api";
import type { OptionItem } from "../../shared/api/types/common";
import { wechatApi, type RecognitionSettings, type WechatBusinessRule, type WechatBusinessType, type WechatIntention, type WechatConversation, type WechatFollowupState, type WechatMessage } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useModalErrorScroll } from "../../shared/hooks/useModalErrorScroll";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useLatestRequest, useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useReferenceRefresh } from "../../shared/hooks/useReferenceRefresh";
import { useSession } from "../../shared/state/session";
import { WechatAnalysisPanel } from "./analysis/WechatAnalysisPanel";
import { WechatMedia } from "./media/WechatMedia";
import { WechatBatchAnalysis } from "./analysis/WechatBatchAnalysis";
import { useConversationSelection } from "./conversations/useConversationSelection";
import { WechatSyncHistory } from "./sync/WechatSyncHistory";
import { WechatFollowupPanel } from "./WechatFollowupPanel";
import { collectorBridge } from "../../shared/api/wechatCollector.api";
import { WechatCollectorControls } from "./sync/WechatCollectorControls";
import { useWechatSenderNames } from "./conversations/useWechatSenderNames";
import "@h5/customers/wechat/H5WechatRecords.css";
import "./WechatPanel.css";

function ConversationSearch({ mobile, searchRef, reset, onSubmit }: {
  mobile: boolean; searchRef: React.RefObject<InputRef>; reset: number; onSubmit: (name: string, message: string) => void;
}) {
  const [draft, setDraft] = useState({ reset, name: "", message: "" });
  if (draft.reset !== reset) setDraft({ reset, name: "", message: "" });
  const submitSearch = () => onSubmit(draft.name, draft.message);
  return <>
        <SearchField ref={searchRef} className={mobile ? undefined : "ui-filter-search"} aria-label="搜索会话" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} onPressEnter={submitSearch} placeholder="搜索会话名称" maxLength={128} />
        <SearchField className={mobile ? undefined : "ui-filter-search"} aria-label="搜索聊天内容" value={draft.message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} onPressEnter={submitSearch} placeholder="聊天内容关键词" maxLength={128} />
        <PermissionButton className="ui-search-submit" permission="wechat.read" type={mobile ? undefined : "primary"} icon={mobile ? undefined : <SearchOutlined aria-hidden />} onClick={submitSearch}>搜索会话</PermissionButton>
  </>;
}

const loadCustomerOptions = (keyword: string) => customersApi.options(keyword);

type Props = { active?: boolean; initialCustomerId?: number; initialConversation?: WechatConversation };
export function WechatPanel({ active = true, initialCustomerId, initialConversation }: Props) {
  const { can } = useSession();
  const canReadCustomers = can("customer.read");
  const searchRef = useRef<InputRef>(null);
  const mobile = useH5Viewport();
  const { arrange, view: listView } = useListViewColumns("WECHAT_CONVERSATIONS", !mobile);
  const [section, setSection] = useState("conversations");
  const canSync = !mobile && can("wechat.manage") && can("wechat.read");
  const view = section === "sync" && !canSync ? "conversations" : section;
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const autoActive = active && view !== "sync" && can("wechat.manage");
  const settingsRequest = useRecoverableQuery(autoActive);
  const [businessRules, setBusinessRules] = useState<WechatBusinessRule[] | null>(null);
  const [rulesError, setRulesError] = useState("");
  const [followupStatuses, setFollowupStatuses] = useState<OptionItem[] | null>(null);
  const [followupStatusError, setFollowupStatusError] = useState("");
  const [followupDirty, setFollowupDirty] = useState(false);
  const followupPendingRef = useRef(false);
  const [followupPending, setFollowupPendingState] = useState(false);
  const setFollowupPending = useCallback((value: boolean) => { followupPendingRef.current = value; setFollowupPendingState(value); }, []);
  const [searchReset, setSearchReset] = useState(0);
  const [keyword, setKeyword] = useState("");
  const [messageKeyword, setMessageKeyword] = useState("");
  const [messagePeriod, setMessagePeriod] = useState<[string, string] | null>(null);
  const filterPanelId = useId();
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [ownerId, setOwnerId] = useState<number | undefined>();
  const [customerId, setCustomerId] = useState<number | undefined>(canReadCustomers ? initialCustomerId : undefined);
  const [filterSearchOpen, setFilterSearchOpen] = useState(false);
  const customerFilter = usePartyOptionSearch(loadCustomerOptions, active && canReadCustomers && filterSearchOpen);
  const filterCustomers = customerFilter.rows;
  const filterCustomerError = customerFilter.error?.message;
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
  const [selectedSize, setPageSize] = useState<number>();
  const pageSize = selectedSize ?? listView?.page_size ?? 20;
  const [error, setError] = useState<NormalizedError | null>(null);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState<WechatConversation | null>(null);
  const [chatFullscreen, setChatFullscreen] = useState(false);
  const [recognition, setRecognition] = useState<RecognitionSettings | null>(null);
  const [recognitionError, setRecognitionError] = useState("");
  const recognitionActive = active && Boolean(target);
  const filtersActive = active && view === "conversations" && showMoreFilters;
  const statusesActive = filtersActive || recognitionActive;
  const recognitionRequest = useRecoverableQuery(recognitionActive);
  const rulesRequest = useRecoverableQuery(filtersActive);
  const followupStatusRequest = useRecoverableQuery(statusesActive);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [messages, setMessages] = useState<WechatMessage[]>([]);
  const { senderLookup, setSenderNames, displaySender } = useWechatSenderNames(target, messages);
  const [messageTotal, setMessageTotal] = useState(0);
  const [messagePage, setMessagePage] = useState(1);
  const [messageSize, setMessageSize] = useState(100);
  const [messageError, setMessageError] = useState<NormalizedError | null>(null);
  const customerSearch = usePartyOptionSearch(loadCustomerOptions, active && canReadCustomers && Boolean(target?.can_manage));
  const options = customerSearch.rows;
  const [knownCustomers, setKnownCustomers] = useState<CustomerOption[]>([]);
  const [customerIds, setCustomerIds] = useState<number[]>([]);
  const [customerError, setCustomerError] = useState("");
  useEffect(() => {
    if (!target || !options.length) return;
    const selected = new Set([...target.customer_ids, ...customerIds]);
    const matches = options.filter(option => selected.has(option.id));
    if (!matches.length) return;
    setKnownCustomers(current => {
      const existing = new Map(current.map(option => [option.id, option]));
      let changed = false;
      for (const option of matches) {
        const before = existing.get(option.id);
        if (before?.customer_no === option.customer_no && before.display_name === option.display_name) continue;
        existing.set(option.id, option);
        changed = true;
      }
      return changed ? [...existing.values()] : current;
    });
  }, [target, options, customerIds]);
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
  const { selectedConversations, setSelectedConversations, selectFiltered, pending: selectionPending, error: selectionError } =
    useConversationSelection(filters, active && view === "conversations");
  const detailSession = useRequestSession(target?.id ?? null);
  // 消息翻页只替换聊天请求，保留同一会话的关联保存和导出操作。
  const messageRequest = useRequestSession(target?.id ?? null);
  const knownCustomersRequest = useLatestRequest();
  const action = useAsyncAction();
  const chatErrorRef = useModalErrorScroll(action.error);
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
    const token = listRequest.start(); setLoading(true); setError(null);
    try { const data = await wechatApi.list({ limit: pageSize, offset: (page - 1) * pageSize, ...filters }); if (listRequest.isCurrent(token)) { setRows(data.items); setTotal(data.total); } }
    catch (err) {
      listRequest.onFailure(token, err, load);
      if (listRequest.isCurrent(token)) { setRows([]); setTotal(0); setError(normalizeError(err)); }
    }
    finally { if (listRequest.isCurrent(token)) setLoading(false); }
  }, [listRequest, page, pageSize, filters]);
  useEffect(() => { if (active) void load(); else listRequest.invalidate(); }, [active, load, listRequest]);
  const loadMessages = useCallback(() => {
    if (!active || !target) return;
    const { token, signal } = messageRequest.startRead(); setMessageLoading(true); setMessageError(null); setMessages([]);
    void wechatApi.messages(target.id, { limit: messageSize, offset: (messagePage - 1) * messageSize, order: "desc" }, signal).then((data) => {
      if (messageRequest.isCurrent(token)) { setMessages(data.items); setMessageTotal(data.total); }
    }).catch((err: unknown) => { if (messageRequest.isCurrent(token)) setMessageError(normalizeError(err)); })
      .finally(() => { if (messageRequest.isCurrent(token)) setMessageLoading(false); });
  }, [active, messageRequest, target?.id, messagePage, messageSize]);
  useEffect(() => { loadMessages(); return messageRequest.invalidate; }, [loadMessages, messageRequest]);
  const loadSettings = useCallback(async () => {
    const token = settingsRequest.start(); setSettingsError("");
    try {
      const result = await wechatApi.autoSettings();
      if (settingsRequest.isCurrent(token)) setAutoEnabled(result.auto_enabled);
    } catch (err) {
      settingsRequest.onFailure(token, err, loadSettings);
      if (settingsRequest.isCurrent(token)) { setAutoEnabled(false); setSettingsError(normalizeError(err).message); }
    }
  }, [settingsRequest]);
  useEffect(() => { if (autoActive) void loadSettings(); }, [autoActive, loadSettings]);
  const loadRecognition = useCallback(async () => {
    const token = recognitionRequest.start();
    setRecognitionError("");
    try {
      const result = await wechatApi.recognitionSettings();
      if (recognitionRequest.isCurrent(token)) setRecognition(result);
    } catch (err) {
      if (!recognitionRequest.isCurrent(token)) return;
      recognitionRequest.onFailure(token, err, loadRecognition);
      setRecognition(null);
      setRecognitionError(normalizeError(err).message);
    }
  }, [recognitionRequest]);
  useEffect(() => { if (recognitionActive) void loadRecognition(); }, [recognitionActive, loadRecognition]);
  const loadRules = useCallback(async () => {
    const token = rulesRequest.start(); setRulesError("");
    try { const result = await wechatApi.leadRules(); if (rulesRequest.isCurrent(token)) setBusinessRules(result.business_types); }
    catch (err) {
      rulesRequest.onFailure(token, err, loadRules);
      if (rulesRequest.isCurrent(token)) { setBusinessRules(null); setRulesError(normalizeError(err).message); }
    }
  }, [rulesRequest]);
  useEffect(() => { if (filtersActive) void loadRules(); }, [filtersActive, loadRules]);
  const loadFollowupStatuses = useCallback(async () => {
    const token = followupStatusRequest.start(); setFollowupStatusError("");
    try { const result = await optionSetsApi.get("WECHAT_FOLLOWUP_STATUS"); if (followupStatusRequest.isCurrent(token)) setFollowupStatuses(result.options ?? []); }
    catch (err) {
      followupStatusRequest.onFailure(token, err, loadFollowupStatuses);
      if (followupStatusRequest.isCurrent(token)) { setFollowupStatuses(null); setFollowupStatusError(normalizeError(err).message); }
    }
  }, [followupStatusRequest]);
  useEffect(() => { if (statusesActive) void loadFollowupStatuses(); }, [statusesActive, loadFollowupStatuses]);
  const refreshFollowupStatuses = useCallback(async () => { if (statusesActive) await loadFollowupStatuses(); }, [statusesActive, loadFollowupStatuses]);
  useReferenceRefresh("optionSets", refreshFollowupStatuses);
  const open = (row: WechatConversation) => {
    setFollowupDirty(false);
    const token = knownCustomersRequest.start(); action.clearError(); replyAction.clearError(); exportAction.clearError(); setCustomerError(""); setKnownCustomers([]); setCustomerIds(row.customer_ids); setSelectedIds([]); setMessagePage(1); setMessageTotal(0); setMessages([]); setMessageError(null); setTarget(row);
    if (canReadCustomers) {
      customerSearch.search("");
      void (row.customer_ids.length ? customersApi.optionsByIds(row.customer_ids) : Promise.resolve([])).then((loaded) => {
        if (!knownCustomersRequest.isCurrent(token)) return;
        setKnownCustomers((current) => [...new Map([...current, ...loaded].map((item) => [item.id, item])).values()]);
      }).catch((err: unknown) => { if (knownCustomersRequest.isCurrent(token)) setCustomerError(normalizeError(err).message); });
    }
  };
  const initialOpen = useRef(initialConversation);
  useEffect(() => {
    if (initialOpen.current) {
      open(initialOpen.current);
      initialOpen.current = undefined;
    }
  });
  const close = () => { if (replyAction.isPending() || action.isPending() || exportAction.isPending() || followupPendingRef.current) return; knownCustomersRequest.invalidate(); detailSession.invalidate(); messageRequest.invalidate(); setTarget(null); setChatFullscreen(false); };
  const save = async () => {
    if (!canReadCustomers || !target?.can_manage || followupPendingRef.current || followupDirty) return;
    const id = target.id; const token = detailSession.current();
    await action.run(async () => { const result = await wechatApi.linkCustomers(id, customerIds, target.customer_ids); if (detailSession.isCurrent(token)) { setCustomerIds(result.customer_ids); setTarget({ ...target, customer_ids: result.customer_ids }); await load(); } });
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

  const clearConversationFilters = () => {
    setPage(1);
    setKeyword(""); setSearchReset(count => count + 1); setMessageKeyword("");
    setKind(undefined); setOwnerId(undefined); setCustomerId(undefined); setLinked(undefined);
    setBusinessType(undefined); setIntention(undefined); setFollowupState(undefined);
    setFollowupStatus(undefined); setMessagePeriod(null);
  };
  function submitSearch(name: string, message: string) {
    setPage(1);
    setKeyword(name.trim());
    setMessageKeyword(message.trim());
  }
  const selectedCustomerIds = useMemo(() => new Set(customerIds), [customerIds]);
  const associationDirty = target != null && (target.customer_ids.length !== selectedCustomerIds.size
    || target.customer_ids.some(id => !selectedCustomerIds.has(id)));
  const chatBusy = action.pending || followupPending || replyAction.pending || exportAction.pending;
  const selectedMessageIds = useMemo(() => new Set(selectedIds), [selectedIds]);
  const moreFilterCount = [kind, ownerId, customerId, linked, businessType, followupState, followupStatus, messagePeriod].filter((value) => value !== undefined && value !== null).length;

  return <section className="ui-stack" aria-label="AI获客分析">
    <Tabs className="wechat-workspace-tabs" activeKey={view} onChange={setSection} items={[
      { key: "conversations", label: "会话管理" },
      ...(canSync ? [{ key: "sync", label: "微信同步" }] : []),
      { key: "tasks", label: "任务记录" },
    ]} />
    {active && mobile && can("wechat.manage") && <Alert type="info" showIcon message="请在电脑端（PC）连接微信并获取聊天记录，手机端可查看已同步的会话。" />}
    {active && canSync && <div hidden={view !== "sync"}>
      <WechatCollectorControls onSession={setAssistantSession} onComplete={() => void load()} onSenderNamesChange={setSenderNames} senderLookup={senderLookup} />
    </div>}
    {active && view === "tasks" && <WechatSyncHistory employees={employees} initiallyOpen />}
    <div className="wechat-workspace" hidden={view === "sync"}>
    <div className="wechat-directory" hidden={view !== "conversations"}>
    {settingsError && <ErrorBanner error={{ message: settingsError }} retryPermission="wechat.read" retryText="重新加载设置" onRetry={() => void loadSettings()} />}
    {rulesError && <ErrorBanner error={{ message: `业务分类加载失败：${rulesError}` }} retryPermission="wechat.read" retryText="重新加载分类" onRetry={() => void loadRules()} />}
    {followupStatusError && <ErrorBanner error={{ message: `跟进状态加载失败：${followupStatusError}` }} retryPermission="wechat.read" retryText="重新加载状态" onRetry={() => void loadFollowupStatuses()} />}
    <div className="wechat-directory-title"><CompactPanelHeading><HelpHint label="筛选" text="已同步会话">关键词包含已完成的语音转写和图片识别文本。AI 判断仅供参考；群聊分析反映会话内容，不能直接认定每位关联客户的意向。跟进筛选默认按会话整体；选择关联客户后按该客户的跟进状态筛选。</HelpHint></CompactPanelHeading><span>共 {total} 个</span></div>
    <GroupedToolbar mobile={mobile} mobileClassName="h5-toolbar-searches" className="wechat-search"
      criteria={<ConversationSearch mobile={mobile} searchRef={searchRef} reset={searchReset} onSubmit={submitSearch} />}
      tools={<>
        <Select aria-label="合作意向" allowClear placeholder="全部意向" value={intention} options={Object.entries(INTENTION_LABELS).map(([value, label]) => ({ value, label }))} onChange={(value) => { setPage(1); setIntention(value as WechatIntention | undefined); }} />
        {can("wechat.read") && <ListFilterToggle expanded={showMoreFilters} panelId={filterPanelId}
          activeFilterCount={moreFilterCount} onToggle={() => setShowMoreFilters(value => !value)} />}
      </>}
    />
    {showMoreFilters && <Space id={filterPanelId} wrap className={mobile ? "h5-toolbar-filters" : "wechat-filters ui-filter-bar"}>
      <Select aria-label="会话类型" allowClear placeholder="全部类型" value={kind} options={[{ value: "PRIVATE", label: "私信" }, { value: "GROUP", label: "交易群" }]} onChange={(value) => { setPage(1); setKind(value as "PRIVATE" | "GROUP" | undefined); }} />
      <Select aria-label="来源员工" allowClear showSearch optionFilterProp="label" placeholder="全部员工" value={ownerId} options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))} onChange={(value) => { setPage(1); setOwnerId(value as number | undefined); }} />
      {canReadCustomers && <Select aria-label="关联客户筛选" allowClear showSearch filterOption={false} placeholder="搜索客户" value={customerId} options={[...(customerId && !filterCustomers.some((customer) => customer.id === customerId) ? [{ value: customerId, label: `客户 #${customerId}` }] : []), ...filterCustomers.map((customer) => ({ value: customer.id, label: `${customer.customer_no} ${customer.display_name}` }))]} onSearch={customerFilter.search} onFocus={() => { setFilterSearchOpen(true); customerFilter.search(""); }} onChange={(value) => { setPage(1); setCustomerId(value as number | undefined); }} />}
      {canReadCustomers && <Select aria-label="客户关联状态" allowClear placeholder="全部关联状态" value={linked === undefined ? undefined : linked ? "yes" : "no"} options={[{ value: "yes", label: "已关联" }, { value: "no", label: "待关联" }]} onChange={(value) => { setPage(1); setLinked(value === undefined ? undefined : value === "yes"); }} />}
      <Select aria-label="业务类型" allowClear placeholder="全部业务类型" value={businessType} options={businessRules ? businessRules.map((rule) => ({ value: rule.code, label: `${rule.label}${rule.enabled ? "" : "（已停用）"}` })) : Object.entries(BUSINESS_LABELS).map(([value, label]) => ({ value, label }))} onChange={(value) => { setPage(1); setBusinessType(value as WechatBusinessType | undefined); }} />
      <Select aria-label="跟进情况" allowClear placeholder="全部跟进情况" value={followupState} options={[{ value: "UNRECORDED", label: "未记录" }, { value: "UNSET", label: "未设置状态" }, { value: "SET", label: "已设置状态" }]} onChange={(value) => { setPage(1); setFollowupState(value as WechatFollowupState | undefined); if (value !== "SET") setFollowupStatus(undefined); }} />
      <Select aria-label="跟进状态" allowClear placeholder="全部跟进状态" value={followupStatus} disabled={!followupStatuses} options={(followupStatuses ?? []).map((item) => ({ value: item.value, label: `${item.label}${item.disabled ? "（已停用）" : ""}` }))} onChange={(value) => { setPage(1); setFollowupStatus(value as string | undefined); if (value && followupState && followupState !== "SET") setFollowupState(undefined); }} />
      <BusinessPeriodPicker label="最近沟通时间" placeholder={["沟通开始日期", "沟通结束日期"]}
        value={messagePeriod ? [dayjs(messagePeriod[0]), dayjs(messagePeriod[1])] : null}
        onChange={(dates) => { setPage(1); setMessagePeriod(dates ? [dates[0].format("YYYY-MM-DD"), dates[1].format("YYYY-MM-DD")] : null); }} />
    </Space>}
    {selectionError && <Alert type="error" showIcon message={selectionError} />}
    <Space wrap className={mobile ? undefined : "wechat-selection"}><PermissionButton permission="wechat.manage" loading={selectionPending} onClick={() => void selectFiltered()}>选中筛选结果</PermissionButton><PermissionButton permission="wechat.manage" onClick={() => setSelectedConversations([])}>清空选择</PermissionButton><Typography.Text>已选 {selectedConversations.length} 个可维护会话</Typography.Text></Space>
    </div>
    {active && <WechatBatchAnalysis conversationIds={selectedConversations} selectionPending={selectionPending} enabled={autoEnabled} onComplete={() => void load()}
      view={view === "tasks" ? "tasks" : "selection"} onStarted={() => setSection("tasks")} />}
    <div className="wechat-directory" hidden={view !== "conversations"}>
    {Boolean(employeesError) && <Alert type="error" showIcon message="员工目录加载失败" />}
    {filterCustomerError && <Alert type="error" showIcon message={filterCustomerError} />}
    <ErrorBanner error={error} onRetry={can("wechat.read") ? load : undefined} retrying={loading} />
    <DataTable<WechatConversation> loadFailed={Boolean(error)} className="wechat-conversation-records" rowKey="id" rows={rows} loading={loading} page={page} pageSize={pageSize} total={total}
      emptyText={Object.keys(filters).length ? <FilteredListEmpty
        subject="会话" focusTarget={searchRef} clearLabel="清空会话筛选条件" onClear={clearConversationFilters} /> : <div>暂无会话{!mobile && canSync && <div><button type="button" className="ui-period-shortcut" onClick={() => setSection("sync")}>前往微信同步</button></div>}</div>}
      onPageChange={(next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); }} controlledPaging h5Summary={["name", "customers", "intention", "select", "action"]} scroll={mobile ? undefined : { x: "max-content" }} columns={arrange(wechatConversationColumns({
        mobile, canReadCustomers, selectedConversations, setSelectedConversations, open,
      }))} />
    </div>
    </div>
    <FeatureModal wrapClassName={mobile ? undefined : "wechat-conversation-design"} presentation="workspace" dirty={associationDirty || followupDirty} confirmLoading={chatBusy}
      className={`wechat-chat-dialog${chatFullscreen ? " wechat-chat-dialog--fullscreen" : ""}`} width={chatFullscreen ? "100vw" : 1100} open={Boolean(target)} title={<OverlayTitle icon={<WechatOutlined />}><div className="wechat-chat-dialog__title"><span>{target?.name}</span>{can("wechat.read") && <button type="button" className="wechat-chat-dialog__fullscreen" aria-label={chatFullscreen ? "退出全屏" : "放大到全屏"} title={chatFullscreen ? "退出全屏" : "放大到全屏"} onClick={() => setChatFullscreen((value) => !value)}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={chatFullscreen ? "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" : "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"} /></svg></button>}</div></OverlayTitle>}
      onCancel={close} cancelText="关闭" cancelButtonProps={{ disabled: chatBusy, "aria-label": "关闭" }}
      footer={(_, { CancelBtn }) => <Space>
        {can("wechat.read") && <CancelBtn />}
        {canReadCustomers && target?.can_manage && <PermissionButton permission="wechat.manage" type="primary" disabled={followupPending || followupDirty}
          title={followupDirty ? "请先处理未保存的跟进" : undefined}
          loading={action.pending} onClick={() => void save()}>保存关联</PermissionButton>}
      </Space>} destroyOnHidden>
      {action.error && <Alert ref={chatErrorRef} type="error" showIcon message={action.error.message} />}
      {recognitionError && <ErrorBanner error={{ message: recognitionError }} retryPermission="wechat.read" onRetry={() => void loadRecognition()} />}
      {replyAction.error && <Alert type="error" showIcon message={replyAction.error.message} />}
      {exportAction.error && <Alert type="error" showIcon message={exportAction.error.message} />}
      {(customerError || customerSearch.error) && <Alert type="error" showIcon message={customerError || customerSearch.error?.message} />}
      <div className="wechat-chat-dialog__toolbar"><Space wrap>
        {assistantSession && target?.can_manage && <PermissionButton permission="wechat.manage" loading={replyAction.pending} onClick={openReply}>打开 AI 小窗</PermissionButton>}
        <PermissionButton permission="wechat.export" loading={exportAction.pending} onClick={() => void exportChat()}>导出聊天 JSON</PermissionButton>{can("wechat.export") && <HelpHint label="导出" text={<PermissionButton permission="wechat.export" loading={exportAction.pending} onClick={() => void exportAnalyses()}>导出分析 JSON</PermissionButton>}>导出不含附件原文件。</HelpHint>}</Space>
        {canReadCustomers && <div className="wechat-chat-dialog__customers"><Typography.Text>关联客户</Typography.Text><Select disabled={!target?.can_manage || action.pending || followupPending} mode="multiple" aria-label="关联客户" showSearch filterOption={false} value={customerIds} options={[...new Map([...knownCustomers.filter((customer) => selectedCustomerIds.has(customer.id)), ...options].map((customer) => [customer.id, customer])).values()].map((customer) => ({ value: customer.id, label: `${customer.customer_no} ${customer.display_name}` }))} onSearch={customerSearch.search} onChange={(value) => {
          const ids = value as number[];
          const selected = new Set([...ids, ...(target?.customer_ids ?? [])]);
          setKnownCustomers(current => [...new Map([...current, ...options].filter(option => selected.has(option.id)).map(option => [option.id, option])).values()]);
          setCustomerIds(ids);
        }} /></div>}
      </div>
      <ErrorBanner error={messageError} onRetry={can("wechat.read") ? loadMessages : undefined}
        retryText={mobile ? "重新加载聊天" : undefined} retrying={messageLoading} />
      <Typography.Text type="secondary">最新消息在前</Typography.Text>
      <DataTable<WechatMessage> loadFailed={Boolean(messageError)} className="wechat-chat-messages" scroll={{ x: 720, y: 360 }} rowKey="id" loading={messageLoading} rows={messages} page={messagePage} pageSize={messageSize} total={messageTotal}
        onPageChange={(next, size) => { setMessagePage(size === messageSize ? next : 1); setMessageSize(size); }} controlledPaging h5Summary={["sender", "content"]} columns={[
        { title: "选择", key: "select", width: 64, render: (_, row) => <Checkbox aria-label={`选择消息 ${row.id}`} checked={selectedMessageIds.has(row.id)} onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} /> },
        { title: "时间", dataIndex: "sent_at", width: 190, className: "wechat-chat-messages__time", render: (v: number) => formatWechatTime(new Date(v * 1000)) },
        { title: "发送人", dataIndex: "sender", width: 180, render: displaySender },
        { title: "内容", dataIndex: "content", render: (content: string, row) => <>{content}{(row.kind === "voice" || row.kind === "image") && <WechatMedia key={row.id} message={row} settings={recognition} canManage={Boolean(target?.can_manage)} onRecognitionChanged={() => void load()} />}{(row.kind === "file" || row.kind === "video") && <Typography.Text type="secondary">（附件不保存、不分析）</Typography.Text>}</> },
      ]} />
      {target && <WechatAnalysisPanel key={`analysis-${target.id}`} conversationId={target.id} selectedIds={selectedIds} canManage={target.can_manage} displaySender={displaySender} onConfirmed={() => void load()} />}
      {target && <WechatFollowupPanel key={`followup-${target.id}`} conversationId={target.id} canManage={target.can_followup && can("wechat.followup")} canReadCustomers={canReadCustomers} associationPending={action.pending} customerIds={target.customer_ids} initialCustomerId={customerId} customers={knownCustomers} statuses={followupStatuses} statusesError={followupStatusError} onReloadStatuses={() => void loadFollowupStatuses()}
        onDirtyChange={setFollowupDirty} onPendingChange={setFollowupPending} onSaved={() => void load()} />}
    </FeatureModal>
  </section>;
}
