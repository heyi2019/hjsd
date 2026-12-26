import { beforeEach, vi } from "vitest";
import { poolsApi } from "@/shared/api/pools.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { installmentTotals, pageResponse } from "@fixtures/shared/api/api-responses";
import type { Installment } from "@/shared/api/types/installments";

vi.mock("@/shared/api/download", () => ({ downloadBlob: vi.fn() }));
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");

/**
 * 测试替身：模拟后端 action_availability 下发 available_actions（口径与后端纯函数一致，
 * 已穷举对拍）。生产前端只回显、不判定；这里按最终 status/dispositions/schedules
 * 重新计算，避免各处 spread 覆盖 status 后动作与状态失配。
 */
export const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<Installment[]>>();

export function withBackendActions<T extends {
  status: string;
  dispositions?: { action: string }[];
  schedules?: { status: string }[];
}>(rows: T[]): Installment[] {
  return rows.map((row) => {
    const disps = (row.dispositions ?? []).map((d) => d.action);
    const acts: string[] = [];
    if (!["SETTLED", "DELIVERED", "CLOSED", "CANCELLED"].includes(row.status)) acts.push("pay");
    if (row.status === "SETTLED") acts.push("deliver");
    const hasRec = disps.includes("RECOVER");
    if (["OVERDUE", "DEFAULTED"].includes(row.status) && !hasRec) acts.push("recover");
    if (["PENDING", "ACTIVE", "OVERDUE"].includes(row.status)) acts.push("cancel", "settle_early");
    if (row.status === "OVERDUE") acts.push("default");
    return {
      ...row,
      display_status: row.status,
      available_actions: acts,
      schedules: (row.schedules ?? []).map((s) => ({
        ...s,
        display_status: s.status,
        available_actions: ["CANCELLED", "CLOSED", "DELIVERED", "SETTLED"].includes(row.status) || ["PAID", "WAIVED"].includes(s.status) ? [] : ["waive", "extend"],
      })),
    } as unknown as Installment;
  });
}

export const installments = [
  {
    id: 1,
    inst_no: "HS0001-INS01",
    contract_type: "STOCK_SALE",
    order_id: 10,
    down_payment: "100.00",
    principal: "300.00",
    service_fee: "0.00",
    per_period_service_fee: "0.00",
    per_period: "50.00",
    periods: 4,
    paid_amount: "150.00",
    total_receivable: "300.00",
    remaining_receivable: "150.00",
    status: "ACTIVE",
  },
  {
    id: 2,
    inst_no: "HS0002-INS01",
    contract_type: "STOCK_SALE",
    order_id: 10,
    down_payment: "0.00",
    principal: "200.00",
    service_fee: "0.00",
    per_period_service_fee: "0.00",
    per_period: "100.00",
    periods: 2,
    paid_amount: "200.00",
    total_receivable: "200.00",
    remaining_receivable: "0.00",
    status: "DELIVERED",
  },
].map((item) => ({
  ...item,
  order: {
    id: item.order_id,
    order_no: "HS-2026-0010",
    order_type: "HS",
    trade_date: "2026-10-01",
  },
  schedules: [],
  dispositions: [],
  operation_operators: [],
}));

beforeEach(() => {
  vi.clearAllMocks();
  seedOrderFormFields();
  vi.mocked(poolsApi.list).mockResolvedValue([
    { id: 1, name: "默认账户", code: "A", status: "ACTIVE", is_default: true },
    { id: 2, name: "收款账户乙", code: "B", status: "ACTIVE", is_default: false },
  ]);
  installmentListFixture.mockResolvedValue(withBackendActions(installments));
  vi.mocked(installmentsApi.page).mockImplementation(async ({ limit, offset, sort_desc, ...filters }) => {
    const rows = await installmentListFixture(filters);
    const sorted = [...rows].sort((a, b) => sort_desc ? b.id - a.id : a.id - b.id);
    return pageResponse(sorted.slice(offset, offset + limit), { total: sorted.length, limit, offset });
  });
  // 合计由服务端下发（Decimal 聚合）；「300+200」这类算术的契约在
  // backend tests/v1/test_installment_totals.py，前端只验展示。
  vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals({
    total_receivable: "500.00",
    total_paid: "350.00",
    total_remaining: "150.00",
    total_count: 2,
  }));
  vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([{ id: 10, order_no: "HS-2026-0010", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE" }], { limit: 500 }) as never);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "管理员", is_active: true },
  ]);
});
