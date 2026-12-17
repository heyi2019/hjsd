import { encodeJsonBody, jsonBodyConfig } from "./jsonBody";
import { api } from "./client";
import { idempotencyConfig } from "./idempotency";
import type { PageResponse } from "./types/common";
import type { Installment, InstallmentCancelResult, InstallmentDisposition, InstallmentScheduleInput, InstallmentTotals, Schedule } from "./types/installments";
import type { SaleCustomerInput } from "./orders-api/orders";

/** 分期列表与合计共用同一套筛选条件：改一处即两处同步，杜绝「列表按新条件、合计按旧条件」。 */
export interface InstallmentListParams {
  status?: string;
  order_id?: number;
  contract_type?: string;
  trade_date_from?: string;
  trade_date_to?: string;
  sort_desc?: boolean;
}

export const installmentsApi = {
  previewSalePlan: (payload: { sale_amount: string; down_payment: string; service_fee: string; periods: number; per_period?: string }) =>
    api.post<SaleInstallmentPlan>("/installments/plan", payload).then((r) => r.data),
  recover: (id: number, data: {occurred_on: string; recovery_cost: string; note: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown>}, key: string) => api.post<InstallmentDisposition>(`/installments/${id}/recover`, data, idempotencyConfig(key)).then(r => r.data),
  page: (params: InstallmentListParams & { limit: number; offset: number; sort_desc: boolean }) =>
    api.get<PageResponse<Installment>>("/installments", { params }).then((r) => r.data),
  updateOperationOperators: (id: number, operationKey: string, operator_user_ids: number[]) =>
    api.put<Installment>(`/installments/${id}/operation-operators/${encodeURIComponent(operationKey)}`, { operator_user_ids }).then((r) => r.data),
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
  stockSale: (payload: Partial<Installment> & { order_id: number; first_due_on: string; paid_on: string; pool_id?: number; adjust_final_period?: boolean; schedule?: InstallmentScheduleInput[]; operator_user_ids?: number[]; customer_input?: SaleCustomerInput; delivery_form_extra?: Record<string, unknown>; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Installment>("/installments/stock-sale", payload, idempotencyConfig(key)).then((r) => r.data),
  pay: (
    id: number,
    payload: { amount: string; paid_on: string; period_no?: number; pool_id?: number; note?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> },
    key: string,
  ) =>
    api
      .post<{ installment: Installment; schedule: Schedule; pending_payment_id?: number | null }>(
        `/installments/${id}/payments`,
        payload,
        idempotencyConfig(key),
      )
      .then((r) => r.data),
  linkPendingPayment: (id: number, pendingId: number, pool_id: number, form_extra?: Record<string, unknown>) =>
    api.post<{ installment: Installment; schedule: Schedule | null }>(`/installments/${id}/payments/pending/${pendingId}/link`, { pool_id, form_extra }).then((r) => r.data),
  cancelPendingPayment: (id: number, pendingId: number) =>
    api.delete(`/installments/${id}/payments/pending/${pendingId}`).then(() => undefined),
  cancel: (id: number, payload: { cancelled_on: string; reason?: string; refund_amount?: string; refund_pool_id?: number; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string, origin?: "ORDER") =>
    api.post<InstallmentCancelResult>(`/installments/${id}/${origin === "ORDER" ? "order-cancel" : "cancel"}`, payload, idempotencyConfig(key)).then((r) => r.data),
  completePendingCancellation: (id: number, pendingId: number, payload: { refund_amount: string; refund_pool_id?: number; form_extra?: Record<string, unknown> }) =>
    api.post<InstallmentCancelResult>(`/installments/${id}/cancellations/pending/${pendingId}/complete`, payload).then((r) => r.data),
  discardPendingCancellation: (id: number, pendingId: number) =>
    api.delete(`/installments/${id}/cancellations/pending/${pendingId}`).then(() => undefined),
  settleEarly: (id: number, payload: { paid_on: string; pool_id?: number; note?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Installment>(`/installments/${id}/settle-early`, payload, idempotencyConfig(key)).then((r) => r.data),
  markDefault: (id: number, payload: { reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }) =>
    api.post<Installment>(`/installments/${id}/default`, payload).then((r) => r.data),
  waiveSchedule: (id: number, periodNo: number, payload: { amount: string; waived_on: string; reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Schedule>(`/installments/${id}/schedules/${periodNo}/waive`, payload, idempotencyConfig(key)).then((r) => r.data),
  extendSchedule: (id: number, periodNo: number, payload: { new_due_on: string; reason?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) =>
    api.post<Schedule>(`/installments/${id}/schedules/${periodNo}/extend`, payload, idempotencyConfig(key)).then((r) => r.data),
  markOverdue: (asOf?: string) =>
    api.post<{ marked: number }>("/installments/mark-overdue", undefined, { params: asOf ? { as_of: asOf } : undefined }).then((r) => r.data),
  deliver: async (id: number, payload: { delivered_on: string; note?: string; proof_files?: string[]; bound_phone?: string; bound_phone_owner?: string; operator_user_ids?: number[]; form_extra?: Record<string, unknown> }, key: string) => {
    if (!payload.proof_files?.length) return api.post<Installment>(`/installments/${id}/deliver`, payload, idempotencyConfig(key)).then(r => r.data);
    const body = encodeJsonBody(payload, {
      bytes: 20 * 1024 * 1024, message: "提交内容超过 20 MB，请压缩视频或减少凭证文件后重试",
    });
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
