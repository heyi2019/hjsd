import userEvent from "@testing-library/user-event";
import { beforeEach, vi } from "vitest";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { StudioExpensePanel } from "@/finance/studio/StudioExpensePanel";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";
import { studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";

export let ui: ReturnType<typeof userEvent.setup>;

export const pools = [
  { id: 1, code: "POOL-A", name: "经营主池", status: "ACTIVE" },
  { id: 2, code: "POOL-B", name: "押金池", status: "ACTIVE" },
];

function StudioExpensePanelWithPeriod() {
  const periodState = useBusinessPeriod();
  return <StudioExpensePanel pools={pools} periodState={periodState} />;
}

export function TestStudioExpensePanel() {
  return <BusinessPeriodProvider><StudioExpensePanelWithPeriod /></BusinessPeriodProvider>;
}

export function mockOptionSets() {
  vi.mocked(optionSetsApi.get).mockImplementation(async (code: string) => {
    if (code === "BUSINESS_PERIOD") return { code, options: [{ value: "start_day", label: "16" }] } as never;
    throw new Error(`unexpected option set: ${code}`);
  });
}

export function setupStudioExpenses(rent?: { revision: string; note: string }) {
  const expenseFlows = [
    {
      id: 51, ...rent, flow_no: "CF-001", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "3000.00", source: "OTHER", source_type: "MANUAL", is_reversed: false, status: "APPROVED",
      accounting_attribute: "OPERATING_EXPENSE",
    },
    {
      id: 52, flow_no: "CF-002", pool_id: 2, occurred_on: "2026-10-21", category: "日用", direction: "OUT", amount: "100.00", source: "OTHER", source_type: "MANUAL", is_reversed: false, status: "PENDING",
      accounting_attribute: "OPERATING_EXPENSE",
    },
  ];

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.clearAllMocks();
    clearOptionSetsCache();
    seedOptionSets();
    mockOptionSets();
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async () => []);
    // 明细与三项汇总一次取回；「什么算工作室收支」的口径在 backend
    // tests/backend/integration/finance/cashflow/test_studio_cashflow_summary.py，这里只验展示。
    vi.mocked(studioExpensesApi.comparison).mockResolvedValue({ current: { from_date: "2026-12-16", to_date: "2027-01-15" }, previous: { from_date: "2026-11-16", to_date: "2026-12-15" }, items: [] });
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary(expenseFlows as never, {
      expense: "3000.00",
      net: "-3000.00",
    }));
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "管理员", is_active: true },
    ]);
  });
  return expenseFlows;
}
