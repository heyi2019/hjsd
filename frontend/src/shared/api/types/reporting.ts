/** 经营报表行（月度损益、分润、业务损益、日资金、订单利润）。
 * 按领域拆分的独立类型模块；从本文件路径直接导入。
 * 金额一律以字符串传输，前端不做浮点数计算。 */

interface PayrollAmounts {
  gross: string;
  deduction: string;
  net: string;
}

interface PayrollPerson extends PayrollAmounts {
  employee_id: number | null;
  employee_name: string;
}

export interface PayrollExpenseRow extends PayrollPerson {
  id: number;
  period_start: string | null;
  period_end: string | null;
  paid_on: string;
  recognized_on: string;
}

export interface PayrollExpensesReportData {
  items: PayrollExpenseRow[];
  people: PayrollPerson[];
  total: PayrollAmounts;
}

export interface InvestmentRow {
  month: string;
  investment: string;
  operating_profit: string;
  withdrawal: string;
}

export interface InvestmentReportData {
  items: InvestmentRow[];
  total: Omit<InvestmentRow, "month"> & { net_profit: string };
}

export interface MonthlyPnlRow {
  recognized_income?: string;
  recognized_expense?: string;
  month: string;
  net_profit: string;
  order_profit: string;
  sales_income: string;
  studio_other_income: string;
  studio_expense?: string;
  order_net_profit?: string;
  studio_net?: string;
  cost: string;
  operating_expense: string;
  rebate_income: string;
  operating_profit: string;
}

export interface MonthlyPnlReport {
  from?: string | null;
  to?: string | null;
  total: Omit<MonthlyPnlRow, "month">;
  items: MonthlyPnlRow[];
}

export interface DailyPnlRow {
  operating_profit?: string;
  date: string;
  order_count: number;
  recognized_order_count: number;
  inbound_order_count: number;
  inbound_occupied: string;
  outbound_order_count: number;
  outbound_profit: string;
  order_net_profit?: string;
  studio_net?: string;
  new_customer_count?: number | null;
  new_lead_count?: number | null;
  recognized_income: string;
  recognized_expense: string;
  net_profit: string;
}

export interface CommissionRow {
  allocation_type?: import("./profitAllocation").ProfitAllocationType | null;
  user_id: number | null;
  user_name: string | null;
  order_id: number;
  order_no: string;
  inventory_date?: string | null;
  outbound_date?: string | null;
  profit_base: string | null;
  rate: string;
  needs_adjustment?: boolean;
  allocation_unconfigured?: boolean;
}

export interface CommissionOrderGroup {
  order_id: number;
  order_no: string;
  inventory_date?: string | null;
  outbound_date?: string | null;
  profit_base: string | null;
  personnel_profit_base: string | null;
  needs_adjustment?: boolean;
  allocation_unconfigured?: boolean;
  orders: CommissionRow[];
}

export type MonthlyAmount = { month: string; count: number; amount: string };

export interface CommissionReport {
  total: { order_count: number; profit_base: string };
  order_groups: CommissionOrderGroup[];
  people: { user_id: number; user_name: string; is_active: boolean }[];
  people_summary?: { months?: MonthlyAmount[]; user_id: number; user_name: string; order_count: number; profit_base: string }[];
  pending_order_count?: number;
  unconfigured_order_count?: number;
}

export interface BusinessPnlRow {
  business_mode?: string | null;
  business_type?: string | null;
  order_type: string;
  order_count?: number;
  main_income: string;
  cost: string;
  main_profit: string;
}

export interface BusinessPnlReport {
  total: Omit<BusinessPnlRow, "order_type">;
  items: BusinessPnlRow[];
}

export interface DataCenterSummary {
  operating_profit?: string;
  operating_expense?: string;
  net_profit: string;
  recognized_income?: string;
  recognized_expense?: string;
  order_count: number;
  active_order_count: number;
  sold_cost: string;
  in_transit_cost: string;
  deposit_held: string;
  studio_cost: string;
  account_sale_profit: string;
  studio_other_income: string;
  profit: string;
}

export interface OrderProfitRow {
  personnel_cost?: string;
  order_net_profit?: string;
  order_id: number;
  order_no: string;
  order_type: string;
  trade_date: string;
  sale_date: string;
  status: string;
  income: string;
  cost: string;
  rebate: string;
  net_profit: string;
  extra_values: Record<string, unknown>;
  option_label_snapshot: Record<string, string | Record<string, string>> | null;
}

export interface OrderProfitReport {
  months?: MonthlyAmount[];
  from?: string | null;
  to?: string | null;
  total: { income: string; cost: string; rebate: string; net_profit: string };
  count?: number;
  items: OrderProfitRow[];
}

export type StockGroup = "game" | "channel";

export type AnalysisDimension = "game" | "channel" | "customer" | "efficiency" | "stock" | "age" | "risk" | "ranking" | "performance";
export type MonthlyDetailMetric = "recognized_income" | "recognized_expense" | "studio_other_income" | "studio_expense";

export interface ReportDetailRow {
  source?: string;
  trade_date?: string;
  pool_id?: number;
  pool_name?: string;
  id: number;
  number: string;
  day: string;
  days?: number;
  income?: string;
  cost?: string;
  profit?: string;
  amount?: string;
}

export interface AnalysisRow {
  buyer_count?: number | null;
  key: string;
  name: string;
  kind: string | null;
  count: number;
  cost: string;
  days: string;
  overdue: number | null;
  income: string | null;
  profit: string | null;
  losses: number | null;
  average: string | null;
  rate: string | null;
}

export type PerformanceOrderView = "assigned" | "pending" | "unconfigured";
export interface PerformanceOrder {
  order_id: number;
  order_no: string;
  day: string;
  reason: string | null;
  profit: string | null;
  rate: string | null;
  staff_rate: string | null;
  performance: string | null;
}

export interface CustomerBuyer {
  customer_id?: number | null;
  customer_no: string | null;
  name: string | null;
  count: number;
}

export type CycleMonth = { month: string; count: number; total_days: number };
export type LossDay = { day: string; count: number; profit: string };
