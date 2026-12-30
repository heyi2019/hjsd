import { api, peekFreshGet } from "../client";
import { newDraftKey } from "../writeDraft";
import type { CacheAwareRequestConfig } from "../getCache";
import { encodeJsonBody, jsonBodyConfig } from "../jsonBody";
import { idempotencyConfig, postWithConfirmation } from "../idempotency";
import type { PageResponse } from "../types/common";
import type { ParticipantResolution } from "../types/customers";
import type { EventPostResult } from "../types/order-events";
import type { AllocationStatus, Order } from "../types/orders";
import type { AccountExecutionDetail } from "../types/account-execution";

// 网关按整个 JSON 请求体计算，编辑时还包含并发校验的原值。
function encodeOrderBody(payload: object, ...profiles: unknown[]) {
  const hasVideo = profiles.some(profile => profile && typeof profile === "object" &&
    ["secondary_images", "wallet_realname_images", "business_proof_images", "proof_images"].some(field => {
      const files = (profile as Record<string, unknown>)[field];
      return Array.isArray(files) && files.some(src => typeof src === "string" && src.startsWith("data:video/"));
    }));
  return encodeJsonBody(payload, hasVideo ? {
    bytes: 20 * 1024 * 1024, message: "提交内容超过 20 MB（含编码和编辑前原件），请压缩视频或减少文件后重试",
  } : undefined);
}

export interface OrderLedgerSummary {
  total_count: number;
  in_progress_count: number;
  completed_count: number;
  cancelled_count: number;
  type_total: number;
  status_counts: Record<string, number>;
  type_counts: Record<string, number>;
  game_types: string[];
}

export interface OrderListParams {
  order_type?: string;
  status?: string;
  trade_date_from?: string;
  trade_date_to?: string;
  business_mode?: string;
  game_type?: string;
  account_status?: string;
  allocation_status?: AllocationStatus;
  keyword?: string;
  order_no?: string;
  inventory_operator_ids?: number[];
  sale_operator_ids?: number[];
  sort_desc?: boolean;
  mine?: boolean;
  limit?: number;
  offset?: number;
}

type OrderExportParams<Mode extends string> = Omit<OrderListParams, "limit" | "offset"> & { mode: Mode };

export type OrderExecutionEditPayload = {
  profile: object;
  expected_profile: Record<string, unknown>;
  events: { id: number; expected?: Record<string, unknown>; expected_amount: string; amount: string; note: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }[];
  new_events?: { operation_type: "IMAGE" | "DESCRIPTION" | "CONSIGNMENT" | "UNLIST"; occurred_at: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[]; note?: string }[];
  cashflows?: { flow_no: string; expected: Record<string, unknown>; amount?: string; pool_id?: number; occurred_at?: string; note?: string | null; operator_user_ids?: number[] }[];
  orders?: { order_id: number; expected: Record<string, unknown>; occurred_at?: string; note?: string | null; form_extra?: Record<string, unknown> }[];
  parties?: { order_id: number; entity_type: "customer" | "counterparty"; entity_id: number; role: string; operation?: "add" | "remove" }[];
};

export type SaleCustomerInput = {
  extra_values?: Record<string, unknown>;
  resolution?: ParticipantResolution;
  display_name: string;
  role: "BUYER" | "CONSIGNOR";
  contact_name?: string;
  phone?: string;
  wechat?: string;
  qq?: string;
  source?: string;
  note?: string;
};

type ExecutionActionOptions = { action: "rebate" | "offsale"; fresh?: boolean };
type ExecutionDetailOptions = { fresh?: boolean; imagePreviews?: boolean; action?: undefined };
type ExecutionActionOrder = Pick<AccountExecutionDetail["orders"][number], "order_id" | "order_no" | "order_type" | "status" | "active_consignments">
  & { events: Pick<AccountExecutionDetail["orders"][number]["events"][number], "id" | "operator">[] };
type ExecutionActionTarget = { account: AccountExecutionDetail["account"] | null; orders: ExecutionActionOrder[] };

const previewParams = { image_previews: true, defer_images: true };

function executionDetail(orderId: number, options: ExecutionActionOptions): Promise<ExecutionActionTarget>;
function executionDetail(orderId: number, options?: ExecutionDetailOptions): Promise<AccountExecutionDetail>;
function executionDetail(orderId: number, options: ExecutionDetailOptions | ExecutionActionOptions = {}) {
  // 只读 GET 使用统一身份和工作室头，无需等待异步 Cookie 读取。
  return api.get<AccountExecutionDetail | ExecutionActionTarget>(`/orders/${orderId}/execution-detail`, {
    withXSRFToken: false,
    ...(options.fresh ? { refreshCache: true } : {}),
    params: options.action ? { action: options.action } : "imagePreviews" in options && options.imagePreviews ? previewParams : undefined,
  } as CacheAwareRequestConfig).then((r) => {
    if (!r.data || !Array.isArray(r.data.orders) || r.data.orders.some((order) =>
      !order || !Array.isArray(order.active_consignments) || order.active_consignments.some((item) =>
        !item || !Number.isSafeInteger(item.event_id) || item.event_id <= 0
        || typeof item.platform !== "string" || !item.platform.trim()
        || typeof item.listed_at !== "string" || !item.listed_at.trim()))) {
      throw new Error("上架状态不可用，请重新加载");
    }
    return r.data;
  });
}

export const ordersApi = {
  stockSale: (orderId: number, payload: {
    amount: string; occurred_on: string; pool_id: number; operator_user_ids?: number[];
    note?: string; bound_phone?: string; bound_phone_owner?: string; sale_amount?: string;
    proof_images?: string[]; business_proof_images?: string[]; customer_input?: SaleCustomerInput; delivery_form_extra?: Record<string, unknown>; form_extra?: Record<string, unknown>;
  }, key: string) => api.post<EventPostResult>(`/orders/${orderId}/stock-sale`, payload, idempotencyConfig(key)).then((r) => r.data),
  ledgerSummary: (params?: {
    mine?: boolean;
    trade_date_from?: string;
    trade_date_to?: string;
    order_type?: string;
    business_mode?: string;
    game_type?: string;
    account_status?: string;
    allocation_status?: AllocationStatus;
    keyword?: string;
    inventory_operator_ids?: number[];
    sale_operator_ids?: number[];
  }, signal?: AbortSignal) => api.get<OrderLedgerSummary>("/orders/ledger-summary", { signal, withXSRFToken: false, params, paramsSerializer: { indexes: null }, awaitFresh: true } as CacheAwareRequestConfig).then((r) => r.data),
  listPage: (params?: OrderListParams & { include_summary?: boolean }, signal?: AbortSignal) =>
    api.get<PageResponse<Order> & { summary?: OrderLedgerSummary }>("/orders", { withXSRFToken: false, params, paramsSerializer: { indexes: null }, signal, awaitFresh: true } as CacheAwareRequestConfig).then((r) => r.data),
  ledgerRow: (orderId: number) =>
    api.get<Order>(`/orders/${orderId}/ledger-row`, { withXSRFToken: false }).then((r) => r.data),
  /** 导出按当前筛选取全部匹配订单，不受页面大小影响。 */
  exportCsv: (params: OrderExportParams<"full" | "visible"> & { column_template?: string }) =>
    api
      .get<Blob>("/orders/export.csv", { params: { ...params, _t: Date.now() }, paramsSerializer: { indexes: null }, responseType: "blob" })
      .then((r) => r.data),
  /** 订单台账 Excel：完整回流含主订单、详情、操作、资金和返点明细；日常查看另含补充明细。 */
  exportXlsx: (params: OrderExportParams<"full" | "readable">) =>
    api
      .get<Blob>("/orders/export.xlsx", { params: { ...params, _t: Date.now() }, paramsSerializer: { indexes: null }, responseType: "blob" })
      .then((r) => r.data),
  get: (orderId: number, options?: { fresh?: boolean }) =>
    api.get<Order>(`/orders/${orderId}`, options?.fresh ? { refreshCache: true } as CacheAwareRequestConfig : undefined).then((r) => r.data),
  addCustomerRole: (orderId: number, customer_id: number, role: "SELLER" | "CONSIGNOR") =>
    api.post<Order>(`/orders/${orderId}/customer-roles`, { customer_id, role }).then((r) => r.data),
  addCounterpartyRole: (orderId: number, counterparty_id: number) =>
    api.post<Order>(`/orders/${orderId}/counterparty-roles`, { counterparty_id, role: "PEER" }).then((r) => r.data),
  executionDetail,
  cachedOrderHeading(orderId: number) {
    const cached = peekFreshGet(`/orders/${orderId}/execution-detail`, previewParams) as AccountExecutionDetail | undefined;
    const order = Array.isArray(cached?.orders) && cached.orders.find(item => item?.order_id === orderId);
    return order && order.order_no ? { orderId, number: order.order_no, game: order.game_type_label } : null;
  },
  executionImage: (orderId: number, field: "secondary_images" | "wallet_realname_images" | "account_images", index: number, version?: string, thumbnail = false) =>
    api.get<{ image: string }>(`/orders/${orderId}/execution-images/${field}/${index}`, { refreshCache: true, params: { version, ...(thumbnail && { thumbnail: true }) } } as CacheAwareRequestConfig).then((r) => r.data.image),
  updateExecution: async (orderId: number, payload: OrderExecutionEditPayload) => {
    const body = encodeOrderBody(payload, payload.profile, payload.expected_profile);
    const config = payload.new_events?.length
      ? { ...jsonBodyConfig, headers: { ...jsonBodyConfig.headers, ...idempotencyConfig(newDraftKey()).headers } }
      : jsonBodyConfig;
    return api.patch<{ ok: boolean }>(`/orders/${orderId}/execution-edit`, body, config).then((r) => r.data);
  },
  cancel: (orderId: number, payload: { reason: string; form_extra?: Record<string, unknown> }) =>
    api.post<Order>(`/orders/${orderId}/cancel`, payload).then((r) => r.data),
  inventoryRefundOption: (orderId: number) =>
    api.get<{ event_id: number; amount: string; portion: string } | null>(
      `/orders/${orderId}/inventory-refund-option`, { refreshCache: true } as CacheAwareRequestConfig,
    ).then((r) => r.data),
  inventoryOffsale: (orderId: number, payload: {
    proof_images?: string[];
    reason: string; occurred_on: string; unlisted_at: string; operator_user_ids?: number[];
    form_extra?: Record<string, unknown>; amount?: string; pool_id?: number; portion?: string; offset_event_id?: number;
  }, key: string) => api.post<{ ok: boolean }>(`/orders/${orderId}/inventory-offsale`, payload, idempotencyConfig(key)).then((r) => r.data),
  proofFiles: (orderNo: string) => api.get<{ items: { id: number; file_name: string }[] }>("/attachments",
    { params: { entity_type: "order", entity_id: orderNo }, bypassCache: true } as CacheAwareRequestConfig)
    .then(r => r.data.items.filter(file => /^(?:业务凭证|换绑凭证-\d+)-[1-3]\.(jpeg|png|webp|mp4|mov|webm)$/.test(file.file_name))),
  proofDownload: (id: number) => api.get<Blob>(`/attachments/${id}/download`,
    { responseType: "blob", bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  create: async (payload: {
    business_proof_images?: string[];
    proof_images?: string[];
    order_type: string;
    trade_date: string;
    account_snapshot?: {
      game_account: string;
      game_type?: string;
      game_password?: string;
      camp_account?: string;
      channel_region?: string;
      bound_phone?: string;
      bound_phone_owner?: string;
      has_secondary?: boolean;
      secondary_images?: string[];
      wallet_realname?: string;
      wallet_realname_images?: string[];
      purchase_price?: string;
      note?: string;
      extra_values?: Record<string, unknown>;
    };
    account_id?: number;
    /** 后端判重：同账号已有「已售出」记录时，用户确认复购回流后置 true 放行。 */
    confirm_repurchase?: boolean;
    owner_id?: number;
    note?: string;
    form_extra?: Record<string, unknown>;
    customer_roles?: { customer_id: number; role: string }[];
    counterparty_roles?: { counterparty_id: number; role: string }[];
    /** 建单客户草稿：后端在订单事务内按昵称和联系方式复用或新建。 */
    customer_note?: string;
    customer_input?: {
      resolution?: ParticipantResolution;
      extra_values?: Record<string, unknown>;
      display_name: string;
      role: string;
      contact_name?: string;
      phone?: string;
      wechat?: string;
      qq?: string;
      source?: string;
      note?: string;
    };
    /** 建单供货方草稿：后端在订单事务内按昵称和类型复用或新建。 */
    counterparty_input?: {
      resolution?: ParticipantResolution;
      source?: string;
      extra_values?: Record<string, unknown>;
      display_name: string;
      type: string;
      role: string;
      contact_name?: string;
      phone?: string;
      wechat?: string;
      qq?: string;
      note?: string;
    };
    initial_buy?: {
      amount: string;
      occurred_on: string;
      pool_id: number;
      portion?: string;
      note?: string;
    };
    initial_costs?: {
      amount: string;
      occurred_on: string;
      pool_id: number;
      flow_category?: string;
      note?: string;
    }[];
  }, key: string) => {
    const body = encodeOrderBody(payload, payload.account_snapshot, payload);
    return postWithConfirmation<Order>("/orders", body, key);
  },
  postEvent: (
    orderId: number,
    payload: {
      event_type: string;
      proof_images?: string[];
      finalize_sale_cancel?: boolean;
      sale_mode?: "FULL" | "INSTALLMENT";
      operation_type?: "IMAGE" | "DESCRIPTION" | "CONSIGNMENT" | "UNLIST";
      amount?: string;
      occurred_on: string;
      pool_id?: number;
      portion?: string;
      delivery_direction?: "BUY" | "SELL";
      offset_event_id?: number;
      reason?: string;
      operator_user_ids?: number[];
      note?: string;
      bound_phone?: string;
      bound_phone_owner?: string;
      form_extra?: Record<string, unknown>;
    },
    key: string,
  ) => api.post<EventPostResult>(`/orders/${orderId}/events`, payload, idempotencyConfig(key)).then((r) => r.data),
};
