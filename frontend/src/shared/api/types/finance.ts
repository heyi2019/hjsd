/** 资金账户、存取、划转、流水、返点、对账与财务维度报表。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

export interface Pool {
  id: number;
  code: string;
  name: string;
  status: string;
  /** 仅用于表单预选，可在提交前更改 */
  is_default?: boolean;
  note?: string | null;
}

export interface PoolBalance {
  pool_id: number;
  pool_code: string;
  income: string;
  expense: string;
  transfer_in: string;
  transfer_out: string;
  adjustment?: string;
  cash_balance: string;
  deposit_held: string;
  available: string;
}

export interface FinanceOverviewItem extends PoolBalance {
  pool_name: string;
  status: string;
  is_default: boolean;
  note: string | null;
}

export interface FinanceOverview {
  period: {
    daily?: { day: string; inflow: string; outflow: string }[];
    start: string;
    end: string;
    as_of: string;
    opening: string;
    inflow: string;
    outflow: string;
    net: string;
    adjustment: string;
    transfer_in: string;
    transfer_out: string;
  };
  installment_occupied: string;
  open_count: number;
  open_difference: string;
  items: FinanceOverviewItem[];
  available: string;
  deposit_held: string;
  in_transit_cost: string;
  total_funds: string;
}

/** 资金账户余额汇总：由服务端聚合，前端只展示，不再本地累加。 */
export interface PoolBalanceTotals {
  pool_count: number;
  cash_balance: string;
  available: string;
  deposit_held: string;
}

export interface Deposit {
  counterparty_name?: string | null;
  pool_name?: string | null;
  source_order_no?: string | null;
  held_as_of_today?: string | null;
  revision?: string;
  id: number;
  pool_id: number;
  /** 押金所属账簿：BUSINESS 业务押金 / STUDIO 工作室运营押金。 */
  ledger_type: "BUSINESS" | "STUDIO" | string;
  counterparty_id?: number | null;
  counterparty_no?: string | null;
  customer_id?: number | null;
  customer_no?: string | null;
  customer_name?: string | null;
  source_order_id?: number | null;
  paid_amount: string;
  returned_amount: string;
  lost_amount?: string;
  status: string;
  paid_on: string;
  expected_release_on?: string | null;
  released_on?: string | null;
  note?: string | null;
  form_extra?: Record<string, unknown> | null;
  /** 押金剩余：实收 − 已退 − 已损失，且不小于 0；后端下发，前端不再相减。 */
  remaining_amount: string;
  /** 后端根据押金状态和已退、已损金额计算的可用业务动作。 */
  available_actions: string[];
  operator?: string | null;
  operation_operators?: DepositOperationOperator[];
  action_history?: DepositAction[];
}

export interface DepositAction {
  form_extra?: Record<string, unknown> | null;
  flow_no: string;
  action: "HOLD" | "RETURN" | "LOSS" | "CANCEL";
  occurred_on: string;
  amount: string;
  operator_user_ids: number[];
  operator: string;
}

export interface DepositOperationOperator {
  operation_key: string;
  operator_user_ids: number[];
  occurred_at: string;
}

export interface TransferResult {
  transfer_id: string;
  source_pool_id?: number;
  target_pool_id?: number;
  amount?: string;
  occurred_on?: string;
  cashflows?: Cashflow[];
  operation_operators?: DepositOperationOperator[];
}

export interface Cashflow {
  transfer_pair_state?: "paired" | "restricted" | "missing" | "ambiguous" | null;
  transfer_pair_issue?: "amount" | "date" | "deleted" | null;
  transfer_peer?: { flow_no: string; pool_id: number; pool_name: string; amount: string; direction: string } | null;
  revision?: string;
  is_reclassification?: boolean;
  id: number;
  flow_no: string;
  pool_id: number;
  occurred_on: string;
  occurred_at?: string | null;
  ledger_type: "BUSINESS" | "STUDIO" | string;
  accounting_attribute?: string;
  category: string;
  direction: "IN" | "OUT" | string;
  amount: string;
  source_type: string;
  entry_source?: string | null;
  payroll_month?: string | null;
  payroll_user_id?: number | null;
  payroll_user_name?: string | null;
  source_id?: string | null;
  is_reversed: boolean;
  has_proof?: boolean | null;
  proof_issues?: string[] | null;
  proof_files?: { id: number; file_name: string }[] | null;
  order_id?: number | null;
  order_no?: string | null;
  source: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  operator?: string;
  note?: string | null;
  form_extra?: Record<string, unknown> | null;
  operator_user_ids?: number[] | null;
}

export interface Rebate {
  revision?: string;
  id: number;
  rebate_no: string;
  flow_no?: string | null;
  source_order_id?: number | null;
  rebate_type: "BUY" | "SELL" | "UNSPECIFIED" | string;
  channel?: string | null;
  amount: string;
  status: string;
  collected_on: string;
  collected_at: string;
  note?: string | null;
  created_at?: string;
  operator?: string;
  operator_user_ids?: number[] | null;
  form_extra?: Record<string, unknown> | null;
}

export interface AccountCheckResult {
  start: string;
  end: string;
  as_of: string;
  items: Array<{
    pool_id: number;
    pool_name: string;
    opening: string;
    inflow: string;
    outflow: string;
    transfer_in: string;
    transfer_out: string;
    adjustment: string;
    calculated_balance: string;
    system_balance: string;
    difference: string;
    flow_count: number;
    invalid_transfer_flows: string[];
    matched: boolean;
  }>;
}

export interface CalibrationPreview {
  statement_balance: string;
  current_balance: string;
  projected_balance: string;
}

export interface CalibrationCorrection {
  id: number;
  statement_balance: string;
  reason: string;
  operator: string;
  created_at: string;
}

export interface Reconciliation {
  registration_reason?: string | null;
  resolution_reason?: string | null;
  historical_reason?: string | null;
  created_at?: string;
  resolved_at?: string | null;
  resolved_by?: string | null;
  effective_balance?: string;
  effective_difference?: string;
  corrections?: CalibrationCorrection[];
  adjust_balance?: boolean; auto_matched?: boolean; id: number; pool_id: number; reconciled_on: string; account_label: string; system_balance: string; statement_balance: string; difference: string; status: string; reason?: string | null; note?: string | null; operator?: string | null; operation_operators?: DepositOperationOperator[] }
