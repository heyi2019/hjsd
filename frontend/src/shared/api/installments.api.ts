import { encodeJsonBody, jsonBodyConfig } from "./jsonBody";
import type { CacheAwareRequestConfig } from "./getCache";
import { api } from "./client";
import { idempotencyConfig, postWithConfirmation } from "./idempotency";
import type { PageResponse } from "./types/common";
import type { CollectionFollowup, CollectionFollowupDraft, Installment, InstallmentCancelResult, InstallmentDisposition, InstallmentScheduleInput, InstallmentTotals, Schedule } from "./types/installments";
import type { SaleCustomerInput } from "./orders-api/orders";

/** 分期列表与合计共用同一套筛选条件：改一处即两处同步，杜绝「列表按新条件、合计按旧条件」。 */
export interface InstallmentListParams {
  keyword?: string;
  inst_no?: string;
  status?: string;
  order_id?: number;
  contract_type?: string;
  trade_date_from?: string;
  trade_date_to?: string;
  sort_desc?: boolean;
}

const proofBodyLimit = { bytes: 20 * 1024 * 1024, message: "提交内容超过 20 MB，请压缩视频或减少凭证文件后重试" };

function paymentBody<T extends { proof_images?: string[] }>(payload: T) {
  return payload.proof_images?.length ? encodeJsonBody(payload, proofBodyLimit) : payload;
}

export const installmentsApi = {
  followups: (id: number) => api.get<CollectionFollowup[]>(`/installments/${id}/followups`,
    { bypassCache: true } as CacheAwareRequestConfig).then(r => r.data),
  addFollowup: (id: number, data: CollectionFollowupDraft & { previous_id: number | null }, key: string) =>
    api.post<CollectionFollowup>(`/installments/${id}/followups`, data, idempotencyConfig(key)).then(r => r.data),
  previewSalePlan: (payload: { sale_amount: string; down_payment: string; service_fee: string; periods: number; per_period?: string }) =>
    api.post<SaleInstallmentPlan>("/installments/plan", payload).then((r) => r.data),
  recover: (id: number, data: { expected_revision?: string; occurred_on: string; recovery_cost: string; note: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown>}, key: string) => api.post<InstallmentDisposition>(`/installments/${id}/recover`, data, idempotencyConfig(key)).then(r => r.data),
  page: (params: InstallmentListParams & { limit: number; offset: number; sort_desc: boolean }) =>
    api.get<PageResponse<Installment>>("/installments", { params }).then((r) => r.data),
  updateOperationOperators: (id: number, operationKey: string, operator_user_ids: number[], expected_operator_user_ids: number[]) =>
    api.put<Installment>(`/installments/${id}/operation-operators/${encodeURIComponent(operationKey)}`, { operator_user_ids, expected_operator_user_ids }).then((r) => r.data),
  /** 分期台合计：与 page 共用筛选参数，服务端 Decimal 聚合。 */
  totals: (params?: InstallmentListParams) =>
    api
      .get<InstallmentTotals>("/installments/totals", { params })
      .then((r) => r.data),
  exportCsv: (params?: InstallmentListParams) =>
    api
      .get<Blob>("/installments/export.csv", {
        params: { ...params, _t: Date.now() },
        responseType: "blob",
      })
      .then((r) => r.data),
  exportXlsx: (params?: InstallmentListParams) =>
    api.get<Blob>("/installments/export.xlsx", { params: { ...params, _t: Date.now() }, responseType: "blob" }).then((r) => r.data),
  stockSale: (payload: Partial<Installment> & { order_id: number; first_due_on: string; paid_on: string; pool_id?: number; adjust_final_period?: boolean; schedule?: InstallmentScheduleInput[]; operator_user_ids?: number[]; proof_images?: string[]; business_proof_images?: string[]; customer_input?: SaleCustomerInput; delivery_form_extra?: Record<string, unknown>; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Installment>("/installments/stock-sale", payload, idempotencyConfig(key)).then((r) => r.data),
  pay: (
    id: number,
    payload: { proof_images?: string[]; expected_revision?: string; amount: string; paid_on: string; period_no?: number; pool_id: number; note?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> },
    key: string,
  ) =>
    postWithConfirmation<{ installment: Installment; schedule: Schedule }>(
      `/installments/${id}/payments`, paymentBody(payload), key, result => result.installment?.id === id,
    ),
  cancel: (id: number, payload: { proof_images?: string[]; expected_revision?: string; cancelled_on: string; reason?: string; refund_amount: string; refund_pool_id?: number; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string, origin?: "ORDER") =>
    postWithConfirmation<InstallmentCancelResult>(`/installments/${id}/${origin === "ORDER" ? "order-cancel" : "cancel"}`, paymentBody(payload), key, result => result.installment?.id === id),
  settleEarly: (id: number, payload: { proof_images?: string[]; expected_revision?: string; paid_on: string; pool_id?: number; confirm_recovery?: boolean; note?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    postWithConfirmation<Installment>(`/installments/${id}/settle-early`, paymentBody(payload), key),
  markDefault: (id: number, payload: { expected_revision?: string; reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) =>
    api.post<Installment>(`/installments/${id}/default`, payload).then((r) => r.data),
  waiveSchedule: (id: number, periodNo: number, payload: { expected_revision?: string; amount: string; waived_on: string; reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Schedule>(`/installments/${id}/schedules/${periodNo}/waive`, payload, idempotencyConfig(key)).then((r) => r.data),
  extendSchedule: (id: number, periodNo: number, payload: { expected_revision?: string; new_due_on: string; reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Schedule>(`/installments/${id}/schedules/${periodNo}/extend`, payload, idempotencyConfig(key)).then((r) => r.data),
  markOverdue: (asOf?: string) =>
    api.post<{ marked: number }>("/installments/mark-overdue", undefined, { params: asOf ? { as_of: asOf } : undefined }).then((r) => r.data),
  deliver: async (id: number, payload: { expected_revision?: string; delivered_on: string; note?: string; proof_files?: string[]; bound_phone?: string; bound_phone_owner?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) => {
    if (!payload.proof_files?.length) return api.post<Installment>(`/installments/${id}/deliver`, payload, idempotencyConfig(key)).then(r => r.data);
    const body = encodeJsonBody(payload, proofBodyLimit);
    return api.post<Installment>(`/installments/${id}/deliver`, body, {
      ...jsonBodyConfig, headers: { ...jsonBodyConfig.headers, ...idempotencyConfig(key).headers },
    }).then(r => r.data);
  },
};

export interface SaleInstallmentPlan {
  principal: string;
  down_payment: string;
  service_fee: string;
  periods: number;
  base_amount: string;
  total_schedule_amount: string;
  per_period: string;
  last_period: string;
  per_period_service_fee: string;
  per_period_matches: boolean | null;
}
