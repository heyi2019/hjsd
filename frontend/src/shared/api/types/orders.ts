/** 订单主档与订单挂载的流水/返点/分期/排期行。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

import type { OrderAttachment, OrderAuditEntry, OrderEvent } from "./order-events";

export type AllocationStatus = "pending" | "allocated";

export interface OrderType {
  id: number;
  code: string;
  name: string;
  is_zero_principal?: boolean;
  is_active: boolean;
  description?: string | null;
  sort_order?: number;
  sequence_prefix?: string | null;
}

export interface Order {
  id: number;
  order_no: string;
  order_type: string;
  business_mode?: string | null;
  business_type?: string | null;
  value_added_service?: string | null;
  trade_date: string;
  profit_rule_id?: number | null;
  profit_rule?: "profit_allocation_rule_01" | "profit_allocation_rule_02" | null;
  account_id?: number | null;
  stock_no?: string | null;
  status: string;
  note?: string | null;
  account_game_type?: string | null;
  account_game_type_label?: string | null;
  account_game_account?: string | null;
  account_channel_region?: string | null;
  account_channel_region_label?: string | null;
  account_business_mode?: string | null;
  business_operator?: string | null;
  account_status?: string | null;
  customers?: { id?: number; name: string; role: string }[];
  counterparties?: { id?: number; name: string; role: string }[];
  supplier_linked?: boolean | null;
  supplier_name?: string | null;
  party_name?: string | null;
  party_type?: "customer" | "counterparty" | null;
  party_role?: string | null;
  party_source?: string | null;
  party_source_label?: string | null;
  party_created_by?: string | null;
  party_created_at?: string | null;
  inventory_entry_at?: string | null;
  inventory_operator?: string | null;
  sale_at?: string | null;
  outbound_at?: string | null;
  sale_operator?: string | null;
  operation_operator?: string | null;
  in_hand_time?: string | null;
  sale_amount?: string | null;
  cost_amount?: string | null;
  profit_base?: string | null;
  cancellation_profit_date?: string | null;
  system_offsale_profit_date?: string | null;
  consignment_profit_recognition_date?: string | null;
  last_event_type?: string | null;
  last_event_amount?: string | null;
  last_event_on?: string | null;
  installment_principal?: string | null;
  installment_paid?: string | null;
  installment_periods?: number | null;
  installment_status?: string | null;
  installment_display_status?: string | null;
  allocation_status?: AllocationStatus | null;
  profit_allocation_allowed?: boolean;
  profit_allocation_block_reason?: string | null;
  events?: OrderEvent[];
  cashflows?: OrderCashflow[];
  rebates?: OrderRebate[];
  installment?: OrderInstallment | null;
  installment_cancel_target?: (Pick<OrderInstallment, "id" | "inst_no" | "order_id" | "paid_amount"> & { revision?: string }) | null;
  installment_cancel_block_reason?: string | null;
  installment_schedule?: OrderScheduleRow[];
  audit?: OrderAuditEntry[];
  attachments?: OrderAttachment[];
  extra_values?: Record<string, unknown>;
  /** 自定义扩展字段历史值（按 field_key 归集）；删除/停用字段的值仍保留在此，详情展示时兜底。 */
  form_extra?: Record<string, unknown> | null;
  /** 建单时的账号文本快照。 */
  account_snapshot?: {
    game_account: string;
    game_type?: string | null;
    game_type_label?: string | null;
    game_password?: string | null;
    camp_account?: string | null;
    channel_region?: string | null;
    channel_region_label?: string | null;
    bound_phone?: string | null;
    bound_phone_owner?: string | null;
    has_secondary?: boolean | null;
    account_description?: string | null;
    extra_values?: Record<string, unknown> | null;
    /** 二次验证佐证图（data URL，最多 3 张）；仅「有无二次」为有时的上传结果。 */
    secondary_images?: string[] | null;
    wallet_realname?: string | null;
    /** 钱包实名已注销佐证图（data URL，最多 3 张）。 */
    wallet_realname_images?: string[] | null;
    purchase_price?: string | null;
    note?: string | null;
  } | null;
}

export interface OrderCashflow {
  pool_name?: string | null;
  flow_no: string;
  pool_id: number;
  occurred_on: string;
  occurred_at?: string | null;
  category: string;
  direction: string;
  amount: string;
  source_type: string;
  source_id?: string | null;
  note?: string | null;
  operator: string;
}

export interface OrderRebate {
  id: number;
  rebate_no: string;
  rebate_type: string;
  channel?: string | null;
  amount: string;
  collected_on: string;
  note?: string | null;
  created_at?: string;
  operator: string;
}

export interface OrderInstallment {
  id: number;
  inst_no: string;
  order_id: number;
  contract_type: string;
  principal: string;
  down_payment: string;
  service_fee: string;
  periods: number;
  per_period_service_fee: string;
  per_period: string;
  paid_amount: string;
  waived_amount: string;
  bad_debt_amount: string;
  status: string;
  delivered_on?: string | null;
  first_due_on?: string | null;
  note?: string | null;
}

export interface OrderScheduleRow {
  id: number;
  installment_id: number;
  period_no: number;
  due_on: string;
  due_amount: string;
  received_amount: string;
  waived_amount: string;
  status: string;
}
export type BusinessOrderType = "HS" | "TH" | "DG";
