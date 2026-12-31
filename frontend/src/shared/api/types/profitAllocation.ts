/** 订单利润分润比例与汇总。金额一律以字符串传输，前端不做浮点数计算。 */

export interface ProfitAllocation {
  id: number;
  order_id: number;
  user_id?: number | null;
  role: string;
  allocation_type?: "BUY" | "SELL" | "OPERATION" | "COMPANY" | null;
  allocation_rate: string;
  effective_rate?: string;
  allocation_amount?: string;
  total_rate?: string;
  total_amount?: string;
}

export type ProfitAllocationType = "BUY" | "SELL" | "OPERATION" | "COMPANY";
export type RemainderRecipient = { allocation_type: Exclude<ProfitAllocationType, "COMPANY">; user_id: number };

export type ProfitRuleDirection = "PROFIT" | "LOSS";

export interface ProfitRule {
  direction: ProfitRuleDirection | "BOTH";
  id: number;
  rule_type: "profit_allocation_rule_01" | "profit_allocation_rule_02";
  starts_on: string | null;
  ends_on: string | null;
  profit_rate: string | null;
  loss_rate: string | null;
}

export type ProfitRuleInput = Omit<ProfitRule, "id">;

export interface ProfitAllocationTypeTotal {
  allocation_rate: string;
  allocation_amount: string;
}

export interface ProfitAllocationList {
  revision?: string;
  items: ProfitAllocation[];
  total: number;
  order_profit: string;
  company_rate: string | null;
  company_rate_editable: boolean;
  rule_configured: boolean;
  needs_adjustment: boolean;
  allocation_allowed: boolean;
  allocation_block_reason?: string | null;
  profit_rule?: "profit_allocation_rule_01" | "profit_allocation_rule_02" | null;
  sale_date?: string | null;
  remainder_recipient?: RemainderRecipient | null;
  allocatable_profit: string | null;
  totals_by_type: Partial<Record<ProfitAllocationType, ProfitAllocationTypeTotal>>;
  action_candidates: Record<ProfitAllocationType, number[]>;
  override_flags: { BUY: boolean; SELL: boolean; OPERATION: boolean };
  form_rows: { allocation_type: ProfitAllocationType; employee_ids: number[]; role: string; allocation_rate: string; allocation_amount: string }[];
}
