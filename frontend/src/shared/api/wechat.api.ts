import { api } from "./client";
import { idempotencyConfig } from "./idempotency";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";

export type WechatRegistrationMode = "OFF" | "ALL" | "LOW" | "MEDIUM" | "HIGH";
type AutoSettings = { auto_enabled: boolean; registration_mode?: WechatRegistrationMode };
export type WechatBusinessType = string;
export type WechatIntention = "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";
export type WechatBusinessRule = { code: string; label: string; enabled: boolean; keywords: string[] };
export type WechatLeadRules = { revision: number; business_types: WechatBusinessRule[] };
export type WechatLeadAnalysis = { id: number; summary: string; business_types: WechatBusinessType[]; business_type_labels?: Record<string, string>; intention: WechatIntention; demand: string | null; follow_up: string | null; evidence_ids: number[]; analyzed_at: string; has_new_messages: boolean; has_updated_recognition?: boolean };
export type WechatFollowupSummary = { id: number; customer_id: number | null; status_code: string | null; status_label: string | null; created_at: string };
export type WechatFollowup = WechatFollowupSummary & { source_customer_no?: string | null; conversation_id: number; note: string | null; created_by: string };
export type CustomerFollowup = WechatFollowup | import("./types/customers").LeadFollowup;
export type WechatFollowupPage = PageResponse<WechatFollowup> & { customer_disabled?: boolean; latest_id: number | null; current_status_code: string | null; current_status_label: string | null };
export type WechatFollowupInput = { customer_id: number | null; expected_latest_id: number | null; change_status: boolean; status_code?: string | null; note?: string | null };
export type WechatFollowupState = "UNRECORDED" | "UNSET" | "SET";
export type WechatManualConfirmation = { analysis_id: number; summary: string; confirmed_by: string; confirmed_at: string; is_latest_analysis: boolean };
export type WechatConversation = { id: number; name: string; kind: "PRIVATE" | "GROUP"; account: string; source_id?: string; owner_id: number; can_manage: boolean; can_followup: boolean; customer_ids: number[]; latest_analysis?: WechatLeadAnalysis | null; latest_manual_confirmation?: WechatManualConfirmation | null; last_message_at?: number | null; latest_followup?: WechatFollowupSummary | null };
export type WechatMessage = { id: number; sent_at: number; sender: string; kind: string; content: string };
export type WechatAnalysis = { lead_data?: { reply_draft?: string | null } | null; kind?: "SINGLE" | "BATCH_SEGMENT" | "BATCH_SUMMARY"; id: number; summary: string; evidence_ids: number[]; message_ids: number[]; manual_summary: string | null; manual_confirmed_by?: string | null; manual_confirmed_at?: string | null; status: string };
export type RecognitionSettings = { voice_enabled: boolean; image_enabled: boolean };
export type AiUsageFilters = { from_date?: string; to_date?: string; model?: string };
export type WechatAiUsage = {
  price_version: string;
  next_before_id?: number | null;
  by_operation: { operation: string; calls: number; total_tokens: number; voice_duration_ms: number; estimated_yuan: string; incomplete_calls: number }[];
  totals: { calls: number; input_tokens: number; output_tokens: number; total_tokens: number; cached_tokens: number; voice_duration_ms: number; estimated_yuan: string; unknown_calls: number; unpriced_calls: number };
  recent: { id: number; operation: string; project?: "FINDER" | "ACQUISITION"; actor_name?: string; attempt_count?: number; unknown_calls?: number; incomplete_calls?: number; attempts?: { id: number; operation: string; model: string; status: string; tokens: { input: number; output: number; total: number; cached: number | null; uncached: number | null } | null; estimated_yuan: string | null; created_at: string }[]; model: string; status: string; conversation_id: number | null; batch_id: number | null; tokens: { input: number; output: number; total: number; cached: number | null; uncached: number | null } | null; duration_ms: number | null; estimated_yuan: string | null; created_at: string }[];
};
export type WechatBatchProgress = Pick<WechatBatch, "id" | "status"> & { item: WechatBatch["items"][number] | null };
export type WechatBatch = { id: number; status: string; items: { conversation_id: number; status: string; processed: number; total: number; cursor: number; max_message_id: number }[] };
export type WechatSyncTaskItem = { id: number; source_id: string; name: string; kind: "PRIVATE" | "GROUP"; requested_since: string; requested_until: string; status: string; submitted_count: number; first_message_at: number | null; last_message_at: number | null; error_code: string | null };
export type WechatSyncTask = { id: number; owner_id: number; account: string; device_id: string; status: string; created_at: string; items: WechatSyncTaskItem[] };
type PageParams = { limit: number; offset: number };
export type ConversationFilters = { conversation_id?: number; keyword?: string; message_keyword?: string; last_message_from?: number; last_message_to?: number; kind?: "PRIVATE" | "GROUP"; linked?: boolean; owner_id?: number; customer_id?: number; business_type?: WechatBusinessType; intention?: WechatIntention; followup_state?: WechatFollowupState; followup_status?: string };

export const wechatApi = {
  aiUsage: (beforeId?: number, filters?: AiUsageFilters) => api.get<WechatAiUsage>("/wechat/ai-usage", { params: beforeId ? { ...filters, before_id: beforeId } : filters, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  issueCollectorGrant: (challenge: string) => api.post<{ code: string }>("/auth/collector-grants", { challenge }).then((r) => r.data),
  verifyCollectorBridge: (proof: string, challenge: string) => api.post<{ verified: boolean }>("/wechat/bridge-verify", { proof, challenge }).then((r) => r.data),
  collectorSettings: () => api.get<{ hours: number }>("/auth/collector-settings", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  saveCollectorSettings: (hours: number, expectedHours: number) => api.put<{ hours: number }>("/auth/collector-settings", { hours, expected_hours: expectedHours }).then((r) => r.data),
  syncTaskList: (params: PageParams) => api.get<{ items: WechatSyncTask[]; limit: number; offset: number }>("/wechat/sync-tasks", { params, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  leadRules: () => api.get<WechatLeadRules>("/wechat/lead-rules", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  saveLeadRules: (expectedRevision: number, businessTypes: WechatBusinessRule[]) => api.put<WechatLeadRules>("/wechat/lead-rules", { expected_revision: expectedRevision, business_types: businessTypes }).then((r) => r.data),
  recognitionSettings: () => api.get<RecognitionSettings>("/wechat/recognition-settings", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  saveRecognitionSettings: (values: RecognitionSettings, expected: RecognitionSettings) => api.put<RecognitionSettings>("/wechat/recognition-settings", { ...values, expected }).then((r) => r.data),
  recognition: (id: number) => api.get<{ message_id: number; voice: { status: string; text: string | null } | null; image: { status: string; text: string | null } | null }>(`/wechat/messages/${id}/recognition`, { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  transcribe: (id: number) => api.post<{ message_id: number; status: string; text: string }>(`/wechat/messages/${id}/transcriptions`, undefined, { timeout: 120000 }).then((r) => r.data),
  recognizeImage: (id: number) => api.post<{ message_id: number; status: string; text: string }>(`/wechat/messages/${id}/image-recognitions`, undefined, { timeout: 120000 }).then((r) => r.data),
  exportConversation: (id: number) => api.get<Blob>(`/wechat/conversations/${id}/export`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  exportAnalyses: (id: number) => api.get<Blob>(`/wechat/conversations/${id}/analyses/export`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  voice: (id: number) => api.get<Blob>(`/wechat/messages/${id}/voice`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  image: (id: number) => api.get<Blob>(`/wechat/messages/${id}/image`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  downloadVoice: (id: number) => api.get<Blob>(`/wechat/messages/${id}/voice/download`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  downloadImage: (id: number) => api.get<Blob>(`/wechat/messages/${id}/image/download`, { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  autoSettings: () => api.get<AutoSettings>("/wechat/analysis-settings", { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  saveAutoSettings: (value: boolean, expected: boolean, mode: WechatRegistrationMode, expectedMode: WechatRegistrationMode) => api.put<AutoSettings>("/wechat/analysis-settings", { auto_enabled: value, expected_auto_enabled: expected, registration_mode: mode, expected_registration_mode: expectedMode }).then((r) => r.data),
  batchList: (params?: { before_id?: number }) => api.get<{ items: WechatBatch[]; next_before_id?: number | null }>("/wechat/batch-analyses", { params, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  batchCreate: (ids: number[], key: string) => api.post<WechatBatch>("/wechat/batch-analyses", { conversation_ids: ids }, idempotencyConfig(key)).then((r) => r.data),
  batchProcess: (id: number, retry: boolean) => api.post<WechatBatch | WechatBatchProgress>(`/wechat/batch-analyses/${id}/process`, { retry_failed: retry }, { timeout: 120000, params: { compact: true } }).then((r) => r.data),
  batchGet: (id: number) => api.get<WechatBatch>(`/wechat/batch-analyses/${id}`, { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  list: (params: PageParams & ConversationFilters, signal?: AbortSignal) => api.get<PageResponse<WechatConversation>>("/wechat/conversations", { params, signal, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  manageableIds: (params: ConversationFilters) => api.get<number[]>("/wechat/conversations/manageable-ids", { params, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  messages: (id: number, params: PageParams & { order?: "asc" | "desc" }, signal?: AbortSignal) => api.get<PageResponse<WechatMessage>>(`/wechat/conversations/${id}/messages`, { params, signal, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  analyses: (id: number) => api.get<WechatAnalysis[]>(`/wechat/conversations/${id}/analyses`, { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  analyze: (id: number, ids: number[]) => api.post<WechatAnalysis>(`/wechat/conversations/${id}/analyses`, { message_ids: ids }, { timeout: 120000 }).then((r) => r.data),
  confirm: (id: number, summary: string, expected: string | null) => api.post<{ id: number; manual_summary: string; manual_confirmed_by: string; manual_confirmed_at: string }>(`/wechat/analyses/${id}/confirm`, { summary, expected_manual_summary: expected }).then((r) => r.data),
  message: (id: number, messageId: number) => api.get<WechatMessage>(`/wechat/conversations/${id}/messages/${messageId}`, { bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  linkCustomers: (id: number, ids: number[], expectedIds: number[]) => api.put<WechatConversation>(`/wechat/conversations/${id}/customers`, { customer_ids: ids, expected_customer_ids: expectedIds }).then((r) => r.data),
  customerFollowups: (id: number, offset: number, limit: number, signal?: AbortSignal) =>
    api.get<PageResponse<CustomerFollowup>>(`/wechat/customers/${id}/followups`, { signal, params: { offset, limit }, bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  latestCustomerFollowup: (id: number, signal?: AbortSignal) => api.get<CustomerFollowup | null>(`/wechat/customers/${id}/latest-followup`, { signal, bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  followups: (id: number, params: PageParams & { customer_id?: number }) => api.get<WechatFollowupPage>(`/wechat/conversations/${id}/followups`, { params, bypassCache: true } as CacheAwareRequestConfig).then((r) => r.data),
  createFollowup: (id: number, payload: WechatFollowupInput, key: string) => api.post<WechatFollowup & { latest_id: number }>(`/wechat/conversations/${id}/followups`, payload, idempotencyConfig(key)).then((r) => r.data),
};
