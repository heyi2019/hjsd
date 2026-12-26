/** 客户档案、客户详情聚合、合作方与需求线索。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

export type PartyContacts = Partial<Record<"contact_name" | "phone" | "wechat" | "qq", string | null>>;
export type ParticipantResolution =
  | { action: "NEW" }
  | { action: "USE"; record_id: number }
  | { action: "UPDATE"; record_id: number; expected_contacts: PartyContacts };

export interface Customer extends PartyContacts {
  revision?: string;
  cumulative_profit?: string | null;
  id: number;
  customer_no: string;
  display_name: string;
  /** 从当前用户可见的关联私信自动获取，不参与客户资料提交。 */
  readonly wechat_uids?: string[];
  source?: string | null;
  note?: string | null;
  status: string;
  created_at?: string | null;
  created_by?: string | null;
  creator_display_name?: string | null;
  merged_into_id?: number | null;
  /** 表单扩展字段值：field_key → 值，由统一字段配置驱动（BAS-04） */
  extra_values?: Record<string, unknown> | null;
}

export interface CustomerSummary {
  total_count: number;
  month_count: number;
  today_count: number;
}

export interface LeadSummary {
  today_count?: number;
  overdue_count?: number;
  total_count: number;
  open_count: number;
}

/** POST /customers 建档时后端用明文联系方式精确判重返回的候选（只提示不拦截）。 */
export interface DuplicateCandidate {
  customer_id: number;
  customer_no: string;
  display_name: string;
  matched_on: string[];
}

export interface CustomerOverview {
  order_count: number;
  active_order_count: number;
  completed_order_count: number;
  cancelled_order_count: number;
  last_trade_date?: string | null;
  cumulative_profit: string | null;
  installment_paid_total: string | null;
  installment_receivable_total: string | null;
  installment_remaining_total: string | null;
  overdue_period_count: number | null;
}

export interface CustomerBusiness {
  order_id: number;
  order_no: string;
  order_type: string;
  status: string;
  trade_date: string;
  owner_id?: number | null;
  roles: string[];
  profit?: string | null;
}

export interface CustomerInstallment {
  id: number;
  inst_no: string;
  order_id: number;
  order_no?: string | null;
  contract_type: string;
  status: string;
  display_status: string;
  principal: string;
  total_receivable: string;
  paid_amount: string;
  remaining_amount: string;
  overdue_periods: number;
  first_due_on?: string | null;
}

export interface CustomerDetail {
  customer: Customer;
  overview: CustomerOverview;
  business: CustomerBusiness[];
  installments: CustomerInstallment[];
  audit: Array<{
    id: number;
    action: string;
    entity_type: string;
    entity_id: string;
    actor: string;
    reason?: string | null;
    occurred_at: string;
  }>;
}

export interface Counterparty extends PartyContacts {
  revision?: string;
  merged_into_id?: number | null;
  merged_into_no?: string | null;
  cumulative_profit?: string | null;
  id: number;
  counterparty_no: string;
  display_name: string;
  type: string;
  status: string;
  source?: string | null;
  note?: string | null;
  created_at?: string;
  created_by?: string | null;
  creator_display_name?: string | null;
  extra_values?: Record<string, unknown>;
  extra_fields?: Array<{ key: string; label: string; section: string; value: unknown }>;
  overview?: CounterpartyOverview | null;
  orders?: CounterpartyOrder[];
}

export interface CounterpartyOverview {
  order_count: number;
  active_order_count: number;
  completed_order_count: number;
  cumulative_profit: string | null;
}

export interface CounterpartyOrder {
  order_id: number;
  order_no: string;
  order_type: string;
  status: string;
  trade_date: string;
  roles: string[];
  profit: string | null;
  profit_recognized?: boolean;
}

export type LeadTodo = "ALL" | "TODAY" | "OVERDUE" | "UNDATED" | "UNASSIGNED";
export type LeadFollowup = { id: number; lead_id: number; source_customer_no?: string; created_by: string; created_at: string; note: string; next_followup_date: string | null };

export interface Lead {
  overdue_days?: number;
  followup_user_id?: number | null;
  followup_user_name?: string | null;
  next_followup_date?: string | null;
  revision?: string;
  customer_disabled?: boolean;
  can_correct_customer?: boolean;
  pending_order_hidden?: boolean;
  converted_order_id?: number | null;
  converted_order_no?: string | null;
  converted_order_cancelled?: boolean | null;
  pending_conversion?: boolean;
  note?: string | null;
  closed_reason?: string | null;
  extra_values?: Record<string, unknown>;
  order_profit?: string | null;
  id: number;
  lead_no: string;
  customer_id: number | null;
  customer_display_name: string;
  request_type: string | null;
  budget?: string | null;
  target: string | null;
  status: string;
  created_by?: string | null;
  creator_display_name?: string | null;
  operation_operators?: Array<{
    operation_key: string;
    operator_user_ids: number[];
    occurred_at: string;
  }>;
}
