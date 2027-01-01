import { sumMoney } from "@/shared/lib/money";
import userEvent from "@testing-library/user-event";
import { beforeEach, onTestFinished, vi } from "vitest";
import { useListConfigStatus } from "@/shared/lib/lists/listColumns";
import { renderHook, within } from "@testing-library/react";
import { resolveMock } from "@fixtures/shared/api/mock-api";
import { overviewMetrics, cashflowPage, poolBalancesResponse, studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { poolsApi } from "@/shared/api/pools.api";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { employeesApi } from "@/shared/api/org.api";
import { useBusinessPeriod } from "@/shared/state/businessPeriod";

export const depositRows = vi.fn<() => Promise<Awaited<ReturnType<typeof depositsApi.page>>["items"]>>();
export const reconciliationRows = vi.fn<() => Promise<Awaited<ReturnType<typeof reconciliationsApi.page>>["items"]>>();
export let ui: ReturnType<typeof userEvent.setup>;

export const pools = [
  { id: 1, code: "POOL-A", name: "经营主池", status: "ACTIVE" },
  { id: 2, code: "POOL-B", name: "押金池", status: "ACTIVE" },
];
export const balance = {
  income: "1000.00",
  expense: "200.00",
  transfer_in: "0.00",
  transfer_out: "0.00",
  deposit_held: "100.00",
  available: "700.00",
};
// Deep 保留缺少账簿和支付日期的历史押金，普通场景使用完整业务押金。
export const deepDeposits = [
  { id: 11, pool_id: 1, counterparty_id: 99, counterparty_no: "CP0016", source_order_id: 7, paid_amount: "500.00", returned_amount: "200.00", remaining_amount: "300.00", status: "PARTIALLY_RETURNED", available_actions: ["RETURN", "LOSS"], expected_release_on: "2026-11-01" },
];
export const deposits = [{ ...deepDeposits[0], ledger_type: "BUSINESS", paid_on: "2026-10-01" }];
export const cashflows = [
  { id: 1, flow_no: "ZC00001", pool_id: 1, occurred_on: "2026-10-17", category: "BUY", direction: "OUT", amount: "500.00", order_no: "HS0001", source_type: "ORDER_EVENT", source_id: "HS0001-EV-BUY-01", source: "ORDER_EVENT", ledger_type: "BUSINESS", accounting_attribute: "SELF_DIRECT_COST" },
  { id: 2, flow_no: "SR00001", pool_id: 1, occurred_on: "2026-10-17", category: "SELL", direction: "IN", amount: "800.00", order_no: "HS0001", source_type: "ORDER_EVENT", source_id: "HS0001-EV-SELL-01", source: "ORDER_EVENT", ledger_type: "BUSINESS", accounting_attribute: "SELF_REVENUE" },
];

const admin = { id: 1, username: "admin", display_name: "管理员", is_active: true };
const scenarios = {
  standard: {
    deposits, cashflows, totalOut: "500.00",
    employees: [admin, { id: 2, username: "finance", display_name: "财务", is_active: true }],
  },
  deep: {
    deposits: deepDeposits,
    cashflows: [
      ...cashflows,
      { id: 3, flow_no: "ZC00002", pool_id: 1, occurred_on: "2026-10-18", category: "CXL", direction: "OUT", amount: "500.00", order_no: "HS0001", source_type: "REVERSAL", source_id: "ZC00001", source: "REVERSAL", reviewed_by: "admin", reviewed_at: "2026-10-18T09:30:00", ledger_type: "BUSINESS", accounting_attribute: "REVERSAL" },
    ],
    totalOut: "1000.00",
    employees: [admin],
  },
};

export function setupFinancePage(mode: keyof typeof scenarios) {
  const scenario = scenarios[mode];
  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    seedOrderFormFields();
    seedOptionSets();
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockImplementation(async (code) => ({
      code, options: code === "BUSINESS_PERIOD" ? [{ value: "start_day", label: "16" }] : [],
    }) as never);
    vi.mocked(depositsApi.page).mockImplementation(async ({ limit, offset }) => {
      const items = await depositRows();
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
    });
    vi.mocked(reconciliationsApi.internalCheck).mockResolvedValue({ start: "2026-11-21", end: "2026-12-20", as_of: "2026-12-15", items: [] });
    vi.mocked(reconciliationsApi.page).mockImplementation(async ({ limit, offset }) => {
      const items = await reconciliationRows();
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
    });

    vi.mocked(listColumnsApi.all).mockResolvedValue([]);
    vi.mocked(poolsApi.list).mockResolvedValue(pools);
    // 余额与汇总一次批量取回（服务端 Decimal 聚合），合计按两池同额计。
    resolveMock(vi.mocked(poolsApi.balances), poolBalancesResponse(
      pools.map((pool) => ({ ...balance, pool_id: pool.id, pool_code: pool.code })),
      { available: "1400.00", deposit_held: "200.00" },
    ));
    vi.mocked(poolsApi.overview).mockImplementation(async () => {
      const [list, result] = await Promise.all([poolsApi.list(), poolsApi.balances()]);
      return { items: result.items.map((item) => {
        const pool = list.find((value) => value.id === item.pool_id)!;
        return { ...item, pool_name: pool.name, status: pool.status,
          is_default: pool.is_default ?? false, note: pool.note ?? null };
      }), available: result.totals.available, deposit_held: result.totals.deposit_held,
      ...overviewMetrics("0.00"), total_funds: sumMoney([result.totals.available, result.totals.deposit_held]) };
    });
    vi.mocked(counterpartiesApi.options).mockResolvedValue([{ id: 99, counterparty_no: "CP0016", display_name: "合作平台" }]);
    resolveMock(vi.mocked(depositRows), scenario.deposits);
    resolveMock(vi.mocked(cashflowsApi.list), cashflowPage(scenario.cashflows, { total_in: "800.00", total_out: scenario.totalOut }));
    vi.mocked(studioExpensesApi.comparison).mockResolvedValue({ current: { from_date: "2026-12-16", to_date: "2027-01-15" }, previous: { from_date: "2026-11-16", to_date: "2026-12-15" }, items: [] });
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([]));
    vi.mocked(reconciliationRows).mockResolvedValue([]);
    vi.mocked(employeesApi.list).mockResolvedValue(scenario.employees);
  });
}

export async function pickSelect(modal: HTMLElement, index: number, title: RegExp) {
  await ui.click(modal.querySelectorAll(".ant-select-selector")[index] as Element);
  // 多个 Select 的下拉都挂在 body 上且历史下拉不销毁 → 必须限定在「最后打开的那个」
  const dropdowns = document.querySelectorAll(".ant-select-dropdown");
  const current = dropdowns[dropdowns.length - 1] as HTMLElement;
  const option = await within(current).findByTitle(title);
  await ui.click(option);
}

export function PeriodReadyProbe() {
  return <span>{useBusinessPeriod().ready ? "周期已就绪" : "周期加载中"}</span>;
}

export function modalContent(): HTMLElement {
  return document.querySelector(".ant-modal-content") as HTMLElement;
}

export function customReceipt(scope: string) {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (actualScope) => actualScope === scope ? [{
    id: 901, order_type_code: scope, field_key: "receipt", label: "自定义凭据",
    field_type: "TEXT", required: true, is_active: true, sort_order: 1,
    locked: false, is_custom: true, section: "FINANCE",
  }] : []);
}

// 按页读取后，切换页签不会再由其他列表的全量响应清除本用例的自定义配置。
export function restoreFinanceColumnsAfterTest() {
  const { result } = renderHook(useListConfigStatus);
  const reload = result.current.retry;
  onTestFinished(async () => {
    vi.mocked(listColumnsApi.all).mockResolvedValue([]);
    await reload();
  });
}
