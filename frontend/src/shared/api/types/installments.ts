/** 分期合约、期次排期、取消结果与逾期处置。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

export const MAX_INSTALLMENT_PERIODS = 120;

export function validInstallmentPeriods(count: number) {
  return Number.isInteger(count) && count > 0 && count <= MAX_INSTALLMENT_PERIODS;
}

export interface Installment {
  revision?: string;
  id: number;
  inst_no: string;
  last_payment_pool_id?: number | null;
  order_id: number;
  contract_type: string;
  principal: string;
  down_payment: string;
  service_fee: string;
  periods: number;
  per_period_service_fee: string;
  per_period: string;
  paid_amount: string;
  bad_debt_amount?: string;
  waived_amount?: string;
  final_period_adjustment?: string;
  /** 总应收：首付 + 每期 × 期数 + 末期调整 − 减免，由后端下发，前端不自行推导。 */
  total_receivable: string;
  /** 剩余应收：总应收 − 已收 − 坏账，且不小于 0；后端下发，前端不再相减。 */
  remaining_receivable: string;
  next_payment?: { period_no: number; due_on: string; remaining_amount: string; is_overdue: boolean } | null;
  is_overdue?: boolean;
  overdue_days?: number | null;
  overdue_remaining?: string | null;
  status: string;
  display_status: string;
  operator?: string | null;
  delivered_on?: string | null;
  note?: string | null;
  order: InstallmentOrderContext;
  schedules: Schedule[];
  dispositions: InstallmentDisposition[];
  operation_operators: InstallmentOperationOperator[];
  /** 后端下发的合约级可用动作（pay/deliver/recover/cancel/settle_early/default/resale）；前端只回显，不自行判定 */
  available_actions: string[];
}

export interface InstallmentOperationOperator {
  operation_key: string;
  operator_user_ids: number[];
  occurred_at: string;
  period_no?: number | null;
  flow_no?: string | null;
  historical_summary?: boolean;
  is_reversed?: boolean;
  form_extra_scope?: string | null;
  form_extra?: Record<string, unknown> | null;
  historical_action?: boolean;
  audit_actor?: string | null;
  amount?: string | null;
  direction?: "IN" | "OUT" | null;
  pool_name?: string | null;
  note?: string | null;
  old_due_on?: string | null;
  new_due_on?: string | null;
}

export interface InstallmentOrderContext {
  id: number;
  order_no: string;
  order_type: string;
  trade_date: string;
  account_game_type?: string | null;
  account_game_account?: string | null;
  account_business_mode?: string | null;
  party_name?: string | null;
  party_customers?: { id: number; name: string }[];
  bound_phone?: string | null;
  bound_phone_owner?: string | null;
}

export interface InstallmentTotals {
  total_receivable: string;
  total_paid: string;
  total_remaining: string;
  total_count: number;
  overdue_count: number;
  reminders?: Record<"DUE_TODAY" | "DUE_SOON" | "OVERDUE", { count: number; amount: string }>;
}

export interface InstallmentCancelResult {
  installment: Installment;
  order_status: string;
  account_status?: string | null;
  refund_amount: string;
}

export interface InstallmentScheduleInput {
  period_no: number;
  due_on: string;
}

export interface Schedule {
  /** 打开期次操作时保留的合约版本。 */
  contract_revision?: string;
  contract_down_payment?: string;
  id: number;
  installment_id: number;
  period_no: number;
  due_on: string;
  service_fee_rate?: string;
  due_amount: string;
  remaining_amount?: string;
  received_amount: string;
  waived_amount?: string;
  status: string;
  display_status: string;
  /** 后端下发的期次可用动作（waive/extend）；前端只回显 */
  available_actions: string[];
}

export interface InstallmentDisposition { id: number; installment_id: number; account_id: number; action: string; occurred_on: string; related_order_id?: number | null; note: string }

export interface CollectionFollowupDraft {
  rescheduled_from?: number | null;
  form_extra?: Record<string, unknown>;
  result: "已联系" | "未接通" | "承诺还款" | "拒绝还款";
  note: string;
  promised_on?: string | null;
  promised_amount?: string | null;
  next_at?: string | null;
}

export interface CollectionFollowup extends CollectionFollowupDraft {
  is_mine?: boolean;
  fulfillment?: {
    status: "待履约" | "部分履约" | "已履约" | "已失约" | "无需催收" | "已重新约期";
    paid: string;
    remaining: string;
    late: boolean;
  } | null;
  id: number;
  employee: string;
  created_at: string;
}
