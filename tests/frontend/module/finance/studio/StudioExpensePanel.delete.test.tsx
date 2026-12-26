/** StudioExpensePanel：工作室支出登记。 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import * as apiClient from "@/shared/api/client";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { StudioExpensePanel } from "@/finance/studio/StudioExpensePanel";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { appMessage } from "@/shared/ui/appFeedback";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";
import { studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";

let ui: ReturnType<typeof userEvent.setup>;

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/attachments.api", () => ({ attachmentsApi: { proofs: async () => [] } }));
vi.mock("@/shared/api/studioExpenses.api");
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
vi.mock("@/shared/api/stocks.api");;

const pools = [
  { id: 1, code: "POOL-A", name: "经营主池", status: "ACTIVE" },
  { id: 2, code: "POOL-B", name: "押金池", status: "ACTIVE" },
];

function StudioExpensePanelWithPeriod() {
  const periodState = useBusinessPeriod();
  return <StudioExpensePanel pools={pools} periodState={periodState} />;
}

function TestStudioExpensePanel() {
  return <BusinessPeriodProvider><StudioExpensePanelWithPeriod /></BusinessPeriodProvider>;
}

const expenseFlows = [
  {
    id: 51, flow_no: "CF-001", revision: "rent-v1", note: "十月租金", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "3000.00", source: "OTHER", source_type: "MANUAL", is_reversed: false, status: "APPROVED",
    accounting_attribute: "OPERATING_EXPENSE",
  },
  {
    id: 52, flow_no: "CF-002", pool_id: 2, occurred_on: "2026-10-21", category: "日用", direction: "OUT", amount: "100.00", source: "OTHER", source_type: "MANUAL", is_reversed: false, status: "PENDING",
    accounting_attribute: "OPERATING_EXPENSE",
  },
];

function mockOptionSets() {
  vi.mocked(optionSetsApi.get).mockImplementation(async (code: string) => {
    if (code === "BUSINESS_PERIOD") return { code, options: [{ value: "start_day", label: "16" }] } as never;
    throw new Error(`unexpected option set: ${code}`);
  });
}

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

describe("StudioExpensePanel：工作室支出", () => {
  it("确认删除仅提交一次，完成后从当前科目明细移除流水", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const summary = vi.mocked(studioExpensesApi.summary);
    vi.mocked(cashflowsApi.remove).mockImplementationOnce(async () => {
      await pending;
      summary.mockResolvedValue(studioExpenseSummary([]));
    });
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    await ui.click(screen.getByRole("button", { name: /^筛选/ }));
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("房租", { selector: ".ant-select-item-option-content" }));
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    let modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    expect(modal).toHaveTextContent("CF-001");
    expect(modal).toHaveTextContent("3,000.00");
    expect(modal).toHaveTextContent("经营主池");
    expect(modal).toHaveTextContent("2026-10-20");
    expect(modal).toHaveTextContent("房租");
    expect(modal).toHaveTextContent("十月租金");
    await ui.click(within(modal).getByRole("button", { name: "取消" }));
    expect(cashflowsApi.remove).not.toHaveBeenCalled();
    expect(row).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除工作室收支" })).toBeNull());
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    const confirm = within(modal).getByRole("button", { name: "确认删除" });
    await ui.dblClick(confirm);
    expect(cashflowsApi.remove).toHaveBeenCalledExactlyOnceWith(51, { expected_revision: "rent-v1", expected: { pool_id: 1, occurred_on: "2026-10-20", direction: "OUT", amount: "3000.00" } });
    await ui.keyboard("{Escape}");
    expect(modal).toBeVisible();
    const callsBeforeRefresh = summary.mock.calls.length;
    await act(async () => { finish(); await pending; });
    expect(await screen.findByText("没有符合条件的工作室收支，请调整筛选条件")).toBeInTheDocument();
    expect(summary).toHaveBeenCalledTimes(callsBeforeRefresh + 1);
    expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ category: "房租" }));
    expect(screen.queryByRole("cell", { name: "CF-001" })).toBeNull();
  });

  it("删除确认沿用明细中的科目名称", async () => {
    const income = { ...expenseFlows[0], direction: "IN", accounting_attribute: "SELF_REVENUE", category: "studio_income_item_01" };
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([income] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await within(row).findByText("货款");
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    expect(modal).toHaveTextContent("货款");
    expect(modal).not.toHaveTextContent("studio_income_item_01");
  });

  it("确认删除后卸载工作室页面，旧流水完成时不向新页面提示成功", async () => {
    let finish!: () => void;
    const pending = new Promise<undefined>((resolve) => { finish = () => resolve(undefined); });
    vi.mocked(cashflowsApi.remove).mockReturnValueOnce(pending);
    const success = vi.spyOn(appMessage, "success");
    try {
      const view = renderLight(<TestStudioExpensePanel />, { user: "admin" });
      const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
      await ui.click(within(row).getByRole("button", { name: "删除" }));
      await ui.click(await screen.findByRole("button", { name: "确认删除" }));
      expect(cashflowsApi.remove).toHaveBeenCalledTimes(1);
      view.unmount();
      await act(async () => { finish(); await pending; });
      expect(success).not.toHaveBeenCalledWith("工作室收支已删除");
    } finally {
      success.mockRestore();
    }
  });

  it("删除失败在确认框提示，允许重试所选流水", async () => {
    vi.mocked(cashflowsApi.remove).mockRejectedValueOnce(new Error("删除失败，请重试")).mockResolvedValueOnce(undefined);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    const confirm = within(modal).getByRole("button", { name: "确认删除" });
    await ui.click(confirm);
    expect(await within(modal).findByText(/删除失败，请重试/)).toBeVisible();
    expect(row).toBeInTheDocument();
    await ui.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除工作室收支" })).toBeNull());
    expect(cashflowsApi.remove).toHaveBeenLastCalledWith(51, { expected_revision: "rent-v1", expected: { pool_id: 1, occurred_on: "2026-10-20", direction: "OUT", amount: "3000.00" } });
  });

  it.each([
    ["VERSION_CONFLICT", 409],
    ["RESOURCE_NOT_FOUND", 404],
  ] as const)("删除遇到 %s 后关闭旧确认并重新读取流水", async (code, status) => {
    const clearCache = vi.spyOn(apiClient, "clearApiCache");
    const success = vi.spyOn(appMessage, "success");
    const warning = vi.spyOn(appMessage, "warning");
    try {
      renderLight(<TestStudioExpensePanel />, { user: "admin" });
      const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
      await ui.click(within(row).getByRole("button", { name: "删除" }));
      const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
      vi.mocked(cashflowsApi.remove).mockRejectedValueOnce({
        isAxiosError: true, response: { status, data: { code, message: "流水状态已变化", details: { cashflow_id: 51 } } },
      });
      const updated = code === "VERSION_CONFLICT" ? [{ ...expenseFlows[0], amount: "1200.00" }] : [];
      vi.mocked(studioExpensesApi.summary).mockImplementationOnce(async () => {
        expect(clearCache).toHaveBeenCalled();
        return studioExpenseSummary(updated as never);
      });
      await ui.click(within(modal).getByRole("button", { name: "确认删除" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "删除工作室收支" })).toBeNull());
      if (code === "VERSION_CONFLICT") {
        const updatedRow = (await screen.findByText("1,200.00")).closest("tr") as HTMLElement;
        await ui.click(within(updatedRow).getByRole("button", { name: "删除" }));
        expect(await screen.findByRole("dialog", { name: "删除工作室收支" })).toHaveTextContent("1,200.00");
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("重新核对"));
      } else {
        expect(await screen.findByText("没有符合条件的工作室收支，请调整筛选条件")).toBeVisible();
        expect(warning).toHaveBeenCalledWith(expect.stringContaining("不可见"));
      }
      expect(cashflowsApi.remove).toHaveBeenCalledTimes(1);
      expect(success).not.toHaveBeenCalled();
    } finally {
      clearCache.mockRestore();
      success.mockRestore();
      warning.mockRestore();
    }
  });


});
