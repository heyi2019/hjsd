import type { CustomerBuyer, PayrollExpensesReportData } from "./types/reporting";
import { api, peekFreshGet } from "./client";
import type { CacheAwareRequestConfig } from "./getCache";
import type { PageResponse } from "./types/common";
import type { AuditLogRow } from "./types/ops";
import type { StockGroup, MonthlyAmount, CycleMonth, LossDay, MonthlyDetailMetric, ReportDetailRow, PerformanceOrder, PerformanceOrderView, InvestmentReportData, AnalysisDimension, AnalysisRow, BusinessPnlReport, CommissionReport, DailyPnlRow, DataCenterSummary, MonthlyPnlReport, OrderProfitReport } from "./types/reporting";

type ReportPeriodParams = { from?: string; to?: string };
type ReportPageParams = { limit?: number; offset?: number; sort_desc?: boolean };
export type ReportExportParams = ReportPeriodParams & { team_id?: number; game?: string; channel?: string; keyword?: string; order_type?: string; allocation_status?: string; desktop_columns?: boolean; mine?: boolean; all_people?: boolean; user_id?: number; sort_desc?: boolean };

function getFreshReport<T>(url: string, params?: ReportPeriodParams, awaitFresh = false): Promise<T> {
  // 报表走共享 GET 缓存（SWR）：写操作会 clearApiCache，切回页面时缓存必已失效；
  // 切 Tab 因此不再强制回源阻塞。函数名保留 getFreshReport 以免触碰所有调用点。
  const config: CacheAwareRequestConfig = { params, skipEmptyCache: true, ...(awaitFresh && { awaitFresh }) };
  return api.get<T>(url, config).then((response) => response.data);
}

// 只有使用共享 GET 缓存的报表可以同步读取。人员薪资每次进入都需重新鉴权。
const reportPaths = {
  dataCenter: "/reports/data-center",
  dailyPnl: "/reports/daily-pnl",
  monthlyPnl: "/reports/monthly-pnl",
  investment: "/reports/investment",
  orderProfit: "/reports/order-profit",
  businessPnl: "/reports/business-pnl",
  commission: "/reports/commission",
  analysis: "/reports/analysis",
};

export function peekReport<K extends keyof typeof reportPaths>(
  key: K, params?: Record<string, boolean | string | number | undefined>,
) {
  return peekFreshGet(reportPaths[key], params, key === "analysis" ? "swr-preview" : 0) as Awaited<ReturnType<typeof reportsApi[K]>> | undefined;
}

export const reportsApi = {
  exportCsv: (name: string, params?: ReportExportParams) => {
    const config: CacheAwareRequestConfig = { params, responseType: "blob", bypassCache: true };
    return api.get<Blob>(`/reports/${name}/export.csv`, config).then((response) => response.data);
  },
  payrollExpenses: (params: ReportPeriodParams) => {
    // 与资金中心工资发放一致，每次打开都校验当前全员工资权限。
    const config: CacheAwareRequestConfig = { params, bypassCache: true };
    return api.get<PayrollExpensesReportData>("/reports/payroll-expenses", config).then(response => response.data);
  },
  investment: (params: ReportPeriodParams) =>
    getFreshReport<InvestmentReportData>(reportPaths.investment, params),
  monthlyPnl: (params?: { from?: string; to?: string }) =>
    getFreshReport<MonthlyPnlReport>(reportPaths.monthlyPnl, params),
  dailyPnl: (params?: ReportPeriodParams & { team_id?: number }) =>
    getFreshReport<{ items: DailyPnlRow[] }>(reportPaths.dailyPnl, params),
  commission: (params?: ReportPeriodParams & ReportPageParams & { mine?: boolean; all_people?: boolean; user_id?: number; allocation_status?: string; notification_id?: number; team_id?: number }) =>
    getFreshReport<CommissionReport>(reportPaths.commission, params),
  businessPnl: (params?: { from?: string; to?: string }) =>
    getFreshReport<BusinessPnlReport>(reportPaths.businessPnl, params),
  dataCenter: (params?: { from?: string; to?: string }) =>
    getFreshReport<DataCenterSummary>(reportPaths.dataCenter, params),
  analysis: (dimension: AnalysisDimension, params: ReportPeriodParams & { team_id?: number } & ReportPageParams) => {
    const query = { ...params, dimension };
    return getFreshReport<AnalysisRow[] | (PageResponse<AnalysisRow> & { buyer_months?: { month: string; count: number }[]; distinct_buyers?: number; cycle_months?: CycleMonth[]; loss_days?: LossDay[]; coverage?: { orders: number; profit: string; pending: number; unconfigured: number } })>(reportPaths.analysis, query, true);
  },
  stockGroups: (params: ReportPeriodParams & { stock_group: StockGroup }) => {
    const query = { ...params, dimension: "stock" };
    return getFreshReport<AnalysisRow[]>("/reports/analysis", query);
  },
  monthlyDetails: (params: ReportPeriodParams & { metric: MonthlyDetailMetric | "sold_cost" }) =>
    getFreshReport<{ items: ReportDetailRow[]; total: string; by_source: Record<string, string> }>("/reports/monthly-details", params),
  customerBuyers: (params: ReportPeriodParams & { group: string }) =>
    getFreshReport<CustomerBuyer[]>("/reports/customer-buyers", params),
  lossOrders: (day: string) => api.get<ReportDetailRow[]>("/reports/loss-orders", { params: { day } }).then(response => response.data),
  analysisOrders: (params: ReportPeriodParams & { dimension: AnalysisDimension; group: string; customer_orders?: boolean; customer_id?: number; overdue?: boolean; cycle?: boolean }) =>
    getFreshReport<ReportDetailRow[]>("/reports/analysis-orders", params),
  inventoryOrders: (params: ReportPeriodParams & { dimension: "stock" | "age"; group: string; overdue?: boolean; stock_group?: StockGroup }) => {
    const query = { ...params, include_total: true };
    return getFreshReport<{ items: ReportDetailRow[]; total: string; by_source: Record<string, string> }>("/reports/analysis-orders", query);
  },
  capitalLedger: (params: ReportPeriodParams, signal: AbortSignal) =>
    api.get<Record<"IN" | "OUT", { items: ReportDetailRow[]; total: string }>>("/reports/capital-ledger",
      { params, signal, awaitFresh: true } as CacheAwareRequestConfig).then(r => r.data),
  investmentFlows: (params: ReportPeriodParams & { direction: "IN" | "OUT" }) => {
    const query = { ...params, include_total: true };
    return getFreshReport<{ items: ReportDetailRow[]; total: string; by_source: Record<string, string> }>("/reports/investment-flows", query);
  },
  performanceOrders: (params: ReportPeriodParams & ReportPageParams & { view: PerformanceOrderView; order_type?: string; team_id?: number; user_id?: number }) =>
    getFreshReport<PageResponse<PerformanceOrder> & { months?: MonthlyAmount[] }>("/reports/performance-orders", params),
  orderProfit: (params?: ReportPeriodParams & ReportPageParams & { game?: string; channel?: string; keyword?: string; order_type?: string; team_id?: number }) =>
    getFreshReport<OrderProfitReport>(reportPaths.orderProfit, params),
};

type AuditListParams = {
  rescale_batch?: string;
  entity_type?: string;
  entity_types?: string;
  option_set_codes?: string;
  option_field_scopes?: string;
  entity_id?: string;
  action?: string;
  actor?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
};

type AuditPage = { items: AuditLogRow[]; total: number };
export const auditApi = {
  peek: (params: AuditListParams) => {
    const cached = peekFreshGet("/audit-logs", params) as AuditPage | undefined;
    return Array.isArray(cached?.items) && Number.isSafeInteger(cached.total) && cached.total >= 0 ? cached : undefined;
  },
  list: (params?: AuditListParams) => api.get<AuditPage>("/audit-logs", { params }).then((r) => r.data),
  actions: () => api.get<{ items: string[] }>("/audit-logs/actions").then((r) => r.data.items),
  entityTypes: () => api.get<{ items: string[] }>("/audit-logs/entity-types").then((r) => r.data.items),
  actors: () => api.get<{ items: Array<{ username: string; display_name: string }> }>("/audit-logs/actors").then((r) => r.data.items),
  entityIds: (entityType: string, keyword: string) => api.get<{ items: string[] }>("/audit-logs/entity-ids", { params: { entity_type: entityType, q: keyword } }).then((r) => r.data.items),
};


