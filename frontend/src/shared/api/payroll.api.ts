import type { ProfitRuleDirection } from "./types/profitAllocation";
import { postWithConfirmation } from "./idempotency";
import { api } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";

export type PayrollPeriod = { start: string; end: string };
export type PayrollIssue = { order_id: number; order_no?: string; reason: string };
export type PayrollItem = { id: number; name: string; kind: "BONUS" | "DEDUCTION"; amount: string; note: string | null };
export type PayrollPayment = { id: number; cashflow_id: number; flow_no: string; gross_amount?: string;
  deduction_cashflow_id?: number | null; deduction_flow_no?: string | null; deduction_amount?: string; pool_id: number; occurred_on: string; amount: string; operator: string; note: string | null; voided_at: string | null };
export type PayrollRow = {
  revision?: string;
  user_id: number; user_name: string; profit: string; bonus: string; deduction: string; carry: string; gross: string;
  result: string; payable: string; next_carry: string; paid: string; remaining: string;
  status: "DRAFT" | "UNPAID" | "PARTIAL" | "PAID" | "SETTLED"; locked_at: string | null;
  pending_orders: PayrollIssue[]; items: PayrollItem[];
  detail_required?: boolean; pending_order_count?: number;
  orders: { order_id: number; order_no: string; amount: string; rule: string; deferred_from?: string; direction?: ProfitRuleDirection | null }[];
  payments: PayrollPayment[];
};
export type PayrollMonth = {
  month: string; period_start: string; period_end: string;
  summary: { payable: string; paid: string; remaining: string; payday: number | null; is_historical: boolean; payment_due: boolean };
  items: PayrollRow[]; unidentified_pending_orders: PayrollIssue[];
};
export type PayrollProject = { id: number; name: string; kind: "BONUS" | "DEDUCTION"; active: boolean };
const fresh = { bypassCache: true } as CacheAwareRequestConfig;

export const payrollApi = {
  period: (on?: string, previous = false, signal?: AbortSignal) => api.get<PayrollPeriod>("/payroll/period", { ...fresh, signal, params: { on, previous } }).then(r => r.data),
  month: (month: string, summaryOnly = false, signal?: AbortSignal) => api.get<PayrollMonth>(`/payroll/periods/${month}`, {
    ...fresh, signal, params: summaryOnly ? { summary_only: true } : undefined,
  }).then(r => r.data?.items && Array.isArray(r.data.items) ? {
    ...r.data,
    items: r.data.items.map(row => row?.detail_required ? { ...row, pending_orders: [], items: [], orders: [], payments: [] } : row),
  } : r.data),
  employee: (month: string, employee: number, signal?: AbortSignal) =>
    api.get<PayrollRow>(`/payroll/periods/${month}/employees/${employee}`, { ...fresh, signal }).then(r => r.data),
  projects: (signal?: AbortSignal) => api.get<PayrollProject[]>("/payroll/projects", { ...fresh, signal }).then(r => r.data),
  saveSettings: (payday: number) => api.put("/payroll/settings", { payday }),
  createProject: (name: string, kind: string) => api.post("/payroll/projects", { name, kind }),
  updateProject: (id: number, name: string, active: boolean) => api.patch(`/payroll/projects/${id}`, { name, active }),
  addItem: (month: string, userId: number, data: { project_id: number; amount: string; note?: string }, key: string) => api.post(`/payroll/periods/${month}/employees/${userId}/items`, data, { headers: { "Idempotency-Key": key } }),
  removeItem: (id: number) => api.delete(`/payroll/items/${id}`),
  settle: (month: string, userId: number, expectedRevision?: string) => api.post(`/payroll/periods/${month}/employees/${userId}/settle`, { expected_revision: expectedRevision }),
  pay: (month: string, userId: number, data: { proof_images?: string[]; expected_revision?: string; pool_id: number; occurred_on: string; amount: string; note?: string }, key: string) => postWithConfirmation<{ id: number }>(`/payroll/periods/${month}/employees/${userId}/payments`, data, key),
};
