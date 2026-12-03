/** StudioExpensePanel：工作室支出登记。 */
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Form } from "antd";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { resolveMockOnce } from "@fixtures/mock-api";
import * as apiClient from "@/shared/api/client";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { StudioExpensePanel } from "@/finance/studio/StudioExpensePanel";
import { useStudioActions } from "@/finance/studio/useStudioActions";
import { useStudioLedger } from "@/finance/studio/useStudioLedger";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { appMessage } from "@/shared/ui/appFeedback";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { studioExpenseSummary } from "@fixtures/api-responses";
import { seedOptionSets } from "@fixtures/optionSetsSeed";

let ui: ReturnType<typeof userEvent.setup>;

vi.mock("@/shared/api/cashflows.api");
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
  { id: 1, code: "POOL-A", name: "经营主池", pool_type: "OPERATING", status: "ACTIVE" },
  { id: 2, code: "POOL-B", name: "押金池", pool_type: "DEPOSIT", status: "ACTIVE" },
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
    id: 51, flow_no: "CF-001", pool_id: 1, occurred_on: "2026-10-20", category: "房租", direction: "OUT", amount: "3000.00", source: "OTHER", source_type: "MANUAL", is_reversed: false, status: "APPROVED",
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
  vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary(expenseFlows as never, {
    expense: "3000.00",
    net: "-3000.00",
  }));
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "管理员", is_active: true },
  ]);
});

async function pickSelect(modal: HTMLElement, index: number, title: RegExp) {
  await ui.click(modal.querySelectorAll(".ant-select-selector")[index] as Element);
  const dropdowns = document.querySelectorAll(".ant-select-dropdown");
  const current = dropdowns[dropdowns.length - 1] as HTMLElement;
  await ui.click(await within(current).findByTitle(title));
}

/** 收支是分段控件（不是下拉），选项直接可点，不再有下拉弹层。 */
async function pickDirection(modal: HTMLElement, label: "支出" | "收入") {
  const item = Array.from(modal.querySelectorAll(".ant-segmented-item")).find((el) =>
    el.textContent?.trim().startsWith(label),
  );
  if (!item) throw new Error(`未找到收支分段项：${label}`);
  await ui.click(item);
}

describe("StudioExpensePanel：工作室支出", () => {
  it("科目筛选变化时复用共享字典而不重新请求科目", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [{
      code: "STUDIO_EXPENSE_ITEM", options: [{ value: "房租", label: "房租" }],
    }] } as never);
    const { result } = renderHook(() => useStudioLedger({ ready: true, period: null } as never, true));
    await waitFor(() => expect(result.current.expenseItems).toEqual([{ value: "房租", label: "房租" }]));
    act(() => result.current.setCategory("房租"));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenCalledTimes(2));
    expect(optionSetsApi.list).toHaveBeenCalledTimes(1);
    expect(optionSetsApi.get).not.toHaveBeenCalled();
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [{
      code: "STUDIO_EXPENSE_ITEM", options: [{ value: "水费", label: "水费" }],
    }] } as never);
    act(() => notifyReferenceDataChanged("optionSets"));
    await waitFor(() => expect(result.current.expenseItems).toEqual([{ value: "水费", label: "水费" }]));
    expect(studioExpensesApi.summary).toHaveBeenCalledTimes(2);
  });
  it.each(["登记", "编辑"])("工作室收支%s提交期间锁定金额", async (action) => {
    if (action === "登记") vi.mocked(cashflowsApi.create).mockReturnValueOnce(new Promise(() => {}));
    else vi.mocked(cashflowsApi.update).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    if (action === "登记") await ui.click(screen.getByRole("button", { name: "记一笔" }));
    else await ui.click(within(screen.getByText("CF-001").closest("tr")!).getByRole("button", { name: "编辑" }));
    const modal = await screen.findByRole("dialog", { name: action === "登记" ? /工作室收支登记/ : /编辑工作室收支/ });
    if (action === "登记") {
      await pickSelect(modal, 0, /经营主池/);
      await pickSelect(modal, 1, /房租/);
      await ui.type(within(modal).getByLabelText("金额"), "100");
    }
    await ui.click(within(modal).getByRole("button", { name: action === "登记" ? "登记入账" : "保存修改" }));
    await waitFor(() => expect(action === "登记" ? cashflowsApi.create : cashflowsApi.update).toHaveBeenCalledTimes(1));
    expect(within(modal).getByLabelText("金额")).toBeDisabled();
    expect(within(modal).getByRole("radio", { name: "收入" })).toBeDisabled();
  });

  it("工作室收支保存后不等待列表刷新即可继续操作", async () => {
    let finishRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    const { result } = renderHook(() => useStudioActions(pools as never, undefined, { current: () => refresh }));
    renderLight(<Form form={result.current.registerForm} />);
    await act(async () => {
      void result.current.submitRegister({ pool_id: 1, direction: "OUT", amount: "100", category: "房租" });
      await Promise.resolve();
    });
    expect(cashflowsApi.create).toHaveBeenCalledTimes(1);
    expect(result.current.write.pending).toBe(false);
    await act(async () => finishRefresh());
  });
  it("工作室收支保存后刷新失败时提示已保存", async () => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    const { result } = renderHook(() => useStudioActions(pools as never, undefined, { current: async () => { throw new Error("刷新失败"); } }));
    renderLight(<Form form={result.current.registerForm} />);
    await act(async () => result.current.submitRegister({ pool_id: 1, direction: "OUT", amount: "100", category: "房租" }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith("工作室收支已保存，但刷新失败，请手动刷新"));
    expect(result.current.write.error).toBeNull();
    warning.mockRestore();
  });
  it.each([undefined, "INVALID"])("无效收支方向 %s 不得登记工作室流水", async (direction) => {
    const { result } = renderHook(() => useStudioActions(pools as never, undefined, { current: async () => undefined }));
    await act(async () => result.current.submitRegister({ pool_id: 1, direction, amount: "100", category: "房租" }));
    expect(cashflowsApi.create).not.toHaveBeenCalled();
    expect(result.current.write.error?.message).toBe("请选择有效的资金流向");
  });
  it("使用调用方周期时不重复加载周期配置", async () => {
    const periodState = { period: null, startDay: 16, ready: true, error: null, retry: vi.fn(), setPeriod: vi.fn(), useCurrentPeriod: vi.fn(), usePreviousPeriod: vi.fn(), useAllPeriods: vi.fn() };
    renderLight(<StudioExpensePanel pools={pools} periodState={periodState} />, { user: "admin" });
    await screen.findByText("CF-001");
    expect(vi.mocked(optionSetsApi.get).mock.calls.filter(([code]) => code === "BUSINESS_PERIOD")).toHaveLength(0);
  });

  it.each(["登记", "编辑"])("工作室%s时员工目录刷新暂停提交", async (action) => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    if (action === "登记") await ui.click(screen.getByRole("button", { name: "记一笔" }));
    else {
      const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
      await ui.click(within(row).getByRole("button", { name: action }));
    }
    const dialog = await screen.findByRole("dialog");
    const button = within(dialog).getByRole("button", { name: action === "登记" ? "登记入账" : "保存修改" });
    await waitFor(() => expect(button).toBeEnabled());
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockReturnValueOnce(pending);
    act(() => notifyReferenceDataChanged("employees"));
    await waitFor(() => expect(button).toBeDisabled());
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(button).toBeEnabled());
  });

  it.each(["登记", "编辑"])("工作室%s表单提示员工目录错误并可重试", async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工服务不可用")).mockReturnValueOnce(pending);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    if (action === "登记") {
      await ui.click(screen.getByRole("button", { name: "记一笔" }));
    } else {
      const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
      await ui.click(within(row).getByRole("button", { name: action }));
    }
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/员工目录加载失败/)).toBeInTheDocument();
    const button = within(dialog).getByRole("button", { name: action === "登记" ? "登记入账" : "保存修改" });
    expect(button).toBeDisabled();
    await ui.click(within(dialog).getByRole("button", { name: "重新加载" }));
    expect(button).toBeDisabled();
    await act(async () => { finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]); await pending; });
    await waitFor(() => expect(within(dialog).queryByText(/员工目录加载失败/)).toBeNull());
    expect(button).toBeEnabled();
    expect(employeesApi.list).toHaveBeenCalledTimes(2);
  });

  it.each(["income", "expense", "net", "count"] as const)("工作室汇总缺少 %s 时提示错误并可重试", async (field) => {
    const incomplete = { ...studioExpenseSummary(expenseFlows as never) } as Awaited<ReturnType<typeof studioExpensesApi.summary>>;
    delete (incomplete as unknown as Record<string, unknown>)[field];
    vi.mocked(studioExpensesApi.summary)
      .mockResolvedValueOnce(incomplete)
      .mockResolvedValueOnce(studioExpenseSummary(expenseFlows as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    expect(await screen.findByText(/工作室收支汇总数据不完整/)).toBeInTheDocument();
    expect(screen.queryByText("CF-001")).toBeNull();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
  });

  it("收支加载失败后连续重试只发一次请求，并显示加载状态", async () => {
    let finish!: (value: Awaited<ReturnType<typeof studioExpensesApi.summary>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof studioExpensesApi.summary>>>((resolve) => { finish = resolve; });
    vi.mocked(studioExpensesApi.summary).mockRejectedValueOnce(new Error("收支加载失败")).mockReturnValueOnce(pending);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    expect(await screen.findByText("收支加载失败")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "重新加载" });
    act(() => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(studioExpensesApi.summary).toHaveBeenCalledTimes(2);
    expect(retry).toHaveClass("ant-btn-loading");
    await act(async () => { finish(studioExpenseSummary(expenseFlows as never)); await pending; });
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
  });

  it("费用科目尚未返回时，收支汇总仍同时开始加载", async () => {
    let finishOptions!: (value: Awaited<ReturnType<typeof optionSetsApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof optionSetsApi.list>>>((resolve) => { finishOptions = resolve; });
    vi.mocked(optionSetsApi.list).mockReturnValue(pending);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    try {
      await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenCalled());
    } finally {
      await act(async () => {
        finishOptions({ items: [{ id: 92, code: "STUDIO_EXPENSE_ITEM", label: "工作室支出费用科目", group: "FUND", editable: true, options: [{ value: "房租", label: "房租" }] }] } as never);
        await pending;
      });
    }
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
  });

  it("费用科目失败后重试成功，旧汇总结果不能覆盖新结果", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof studioExpensesApi.summary>>) => void;
    const oldSummary = new Promise<Awaited<ReturnType<typeof studioExpensesApi.summary>>>((resolve) => { finishOld = resolve; });
    vi.mocked(optionSetsApi.list).mockRejectedValueOnce(new Error("科目配置读取失败"));
    vi.mocked(studioExpensesApi.summary)
      .mockReturnValueOnce(oldSummary)
      .mockResolvedValueOnce(studioExpenseSummary([{ ...expenseFlows[0], flow_no: "CF-NEW" }] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    try {
      expect(await screen.findByText(/选项词典加载失败/)).toBeInTheDocument();
      await ui.click(screen.getByRole("button", { name: "重新加载" }));
      expect(await screen.findByText("CF-NEW")).toBeInTheDocument();
    } finally {
      await act(async () => {
        finishOld(studioExpenseSummary(expenseFlows as never));
        await oldSummary;
      });
    }
    expect(screen.getByText("CF-NEW")).toBeInTheDocument();
    expect(screen.queryByText("CF-001")).not.toBeInTheDocument();
  });

  it("科目筛选可选择工作室收入科目", async () => {
    const income = { ...expenseFlows[0], flow_no: "CF-IN", category: "studio_income_item_01", direction: "IN", amount: "800.00" };
    vi.mocked(studioExpensesApi.summary).mockImplementation(async (params) =>
      params?.category === "studio_income_item_01"
        ? studioExpenseSummary([income] as never, { income: "800.00", net: "800.00" })
        : studioExpenseSummary(expenseFlows as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("货款", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText("CF-IN")).toBeInTheDocument();
    expect(vi.mocked(studioExpensesApi.summary)).toHaveBeenLastCalledWith(expect.objectContaining({ category: "studio_income_item_01" }));
    expect(screen.queryByText("CF-001")).toBeNull();
  });
  it("翻页时加载后端对应页的流水", async () => {
    vi.mocked(studioExpensesApi.summary).mockImplementation(async (params) =>
      studioExpenseSummary([params?.offset === 10 ? expenseFlows[1] : expenseFlows[0]] as never, { count: 201, expense: "3100.00" }));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
    await ui.click(screen.getByTitle("2"));
    expect(await screen.findByText("CF-002")).toBeInTheDocument();
    expect(vi.mocked(studioExpensesApi.summary)).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }));
    expect(screen.queryByText("CF-001")).toBeNull();
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("房租", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(studioExpensesApi.summary)).toHaveBeenLastCalledWith(expect.objectContaining({ category: "房租", offset: 0 })));
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
  });
  it("已冲销原流水在筛选结果中不显示编辑和删除", async () => {
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([{ ...expenseFlows[0], source_type: "MANUAL", ledger_type: "STUDIO", is_reversed: true }] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    expect(within(row).queryByRole("button", { name: "编辑" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "删除" })).toBeNull();
  });
  it("默认汇总全部资金账户且不显示资金账户筛选", async () => {
    mockOptionSets();
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    expect(screen.queryByRole("button", { name: /配置承载池/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /经营主池/ })).not.toBeInTheDocument();
    expect(await screen.findByText("房租")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "资金账户筛选" })).not.toBeInTheDocument();
    expect(document.querySelector(".studio-expense-shell")).toBeTruthy();
    expect(vi.mocked(studioExpensesApi.summary).mock.lastCall?.[0]).not.toHaveProperty("pool_ids");
  });

  it("记一笔按钮独立于筛选栏", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");

    expect(screen.getByRole("button", { name: /记一笔/ })).toBeInTheDocument();
    const filters = document.querySelector<HTMLElement>(".studio-expense-filters");
    expect(filters).not.toBeNull();
    expect(within(filters!).queryByRole("button", { name: /记一笔/ })).not.toBeInTheDocument();
  });

  it("工作室支出筛选区不显示查询按钮", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");

    expect(screen.queryByRole("button", { name: /查询/ })).not.toBeInTheDocument();
  });

  it("费用科目配置入口统一放在设置配置中心", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    expect(screen.queryByRole("button", { name: "配置费用科目" })).not.toBeInTheDocument();
  });

  it("无审批流程时不显示状态筛选", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    expect(screen.queryByRole("combobox", { name: "工作室支出状态" })).not.toBeInTheDocument();
    expect(screen.queryByText("全部状态")).not.toBeInTheDocument();
  });

  it("金额与笔数都取服务端，不与当页明细条数相加", async () => {
    // 故意让后端汇总与两条明细（3000 + 100）对不上：卡片必须显示后端值，
    // 笔数用后端全量 count（42）而非当页 items.length（2），避免 limit 截断漏算。
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary(expenseFlows as never, {
      income: "888.88",
      expense: "777.77",
      net: "111.11",
      count: 42,
    }));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");

    const statRow = document.querySelector(".ui-stat-row") as HTMLElement;
    const cardOf = (label: string) => within(statRow).getByText(label).closest(".ui-stat") as HTMLElement;
    expect(within(cardOf("收入")).getByText("888.88")).toBeInTheDocument();
    expect(within(cardOf("支出")).getByText("777.77")).toBeInTheDocument();
    expect(within(cardOf("净额")).getByText("111.11")).toBeInTheDocument();
    expect(within(cardOf("笔数")).getByText("42")).toBeInTheDocument();
  });

  it("日期筛选和登记日期复用库存中心的日期选择器", async () => {
    mockOptionSets();
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    await screen.findByText("房租");
    expect(screen.getByPlaceholderText("开始日期")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("结束日期")).toBeInTheDocument();
    expect(screen.getAllByLabelText("工作室支出日期区间")).toHaveLength(2);

    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    expect(modal.querySelector(".ant-picker")).toBeInTheDocument();
  });

  it("工作室收支表补齐流水号、来源和建立时间字段", async () => {
    mockOptionSets();
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    await screen.findByText("房租");
    for (const label of ["流水号", "来源", "建立时间"]) {
      expect(screen.getByRole("columnheader", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("columnheader", { name: "状态" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "删除" })).toHaveLength(2);
  });

  it("员工目录缺少历史员工时仍显示流水上的操作人姓名", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([
      { ...expenseFlows[0], operator_user_ids: [2], operator: "历史员工" },
    ] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    expect(await within(row).findByText("历史员工")).toBeInTheDocument();
  });

  it("工作室收支可编辑并回填原记录", async () => {
    resolveMockOnce(vi.mocked(cashflowsApi.update), { ...expenseFlows[0], amount: "3200.00" });
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    const row = screen.getByText("CF-001").closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    expect(await screen.findByText("编辑工作室收支")).toBeInTheDocument();
    expect(screen.getByLabelText("金额")).toHaveValue("3000.00");
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(vi.mocked(cashflowsApi.update)).toHaveBeenCalledWith(51, expect.objectContaining({
      amount: "3000.00",
      occurred_on: "2026-10-20",
      category: "房租",
    })));
  });

  it("编辑时保留未显示的历史自定义字段", async () => {
    const existing = { ...expenseFlows[0], form_extra: { receipt: "历史凭据" } };
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([existing] as never));
    resolveMockOnce(vi.mocked(cashflowsApi.update), existing);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    await ui.click(await screen.findByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(cashflowsApi.update).toHaveBeenCalledWith(51, expect.objectContaining({
      form_extra: { receipt: "历史凭据" },
    })));
  });

  it("编辑工作室收支可清空其他板块的可选字段并保留历史", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "STUDIOEXP" ? [{
      id: 901, order_type_code: scope, field_key: "optional_number", label: "可选数字",
      field_type: "NUMBER", required: false, is_active: true, sort_order: 1,
      locked: false, is_custom: true, section: "FINANCE",
    }] : []);
    const existing = { ...expenseFlows[0], form_extra: { optional_number: 17, other_history: "历史凭据" } };
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([existing] as never));
    resolveMockOnce(vi.mocked(cashflowsApi.update), existing);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const optionalNumber = await screen.findByLabelText("可选数字");
    expect(optionalNumber).toHaveValue("17");
    await ui.clear(optionalNumber);
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(cashflowsApi.update).toHaveBeenCalledWith(51, expect.objectContaining({
      form_extra: { other_history: "历史凭据" },
    })));
  });

  it("工作室收支登记带默认当前操作人", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    await ui.click(screen.getByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    expect(within(modal).getByLabelText("操作人")).toBeInTheDocument();
    expect(employeesApi.list).toHaveBeenCalled();
  });

  it("工作室收支登记弹窗重开后恢复默认操作人", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    await ui.click(screen.getByRole("button", { name: /记一笔/ }));
    const modal = await screen.findByRole("dialog", { name: /工作室收支登记/ });
    await waitFor(() => expect(within(modal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    await ui.click(screen.getByRole("button", { name: /记一笔/ }));
    const reopenedModal = await screen.findByRole("dialog", { name: /工作室收支登记/ });
    await waitFor(() => expect(within(reopenedModal).getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it("删除前显示选中流水和金额，取消后保留流水", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    expect(modal).toHaveTextContent("CF-001");
    expect(modal).toHaveTextContent("3,000.00");
    expect(modal).toHaveTextContent("经营主池");
    expect(modal).toHaveTextContent("2026-10-20");
    await ui.click(within(modal).getByRole("button", { name: "取消" }));
    expect(cashflowsApi.remove).not.toHaveBeenCalled();
    expect(row).toBeVisible();
  });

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
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("房租", { selector: ".ant-select-item-option-content" }));
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    const modal = await screen.findByRole("dialog", { name: "删除工作室收支" });
    const confirm = within(modal).getByRole("button", { name: "确认删除" });
    await ui.dblClick(confirm);
    expect(cashflowsApi.remove).toHaveBeenCalledExactlyOnceWith(51, { expected: { pool_id: 1, occurred_on: "2026-10-20", direction: "OUT", amount: "3000.00" } });
    await ui.keyboard("{Escape}");
    expect(modal).toBeVisible();
    const callsBeforeRefresh = summary.mock.calls.length;
    await act(async () => { finish(); await pending; });
    expect(await screen.findByText("暂无工作室收支")).toBeInTheDocument();
    expect(summary).toHaveBeenCalledTimes(callsBeforeRefresh + 1);
    expect(summary).toHaveBeenLastCalledWith(expect.objectContaining({ category: "房租" }));
    expect(screen.queryByRole("cell", { name: "CF-001" })).toBeNull();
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
    expect(cashflowsApi.remove).toHaveBeenLastCalledWith(51, { expected: { pool_id: 1, occurred_on: "2026-10-20", direction: "OUT", amount: "3000.00" } });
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
        expect(await screen.findByText("暂无工作室收支")).toBeVisible();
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

  it("编辑失败后关闭并重新打开时不残留错误", async () => {
    vi.mocked(cashflowsApi.update).mockRejectedValueOnce(new Error("保存失败，请重试"));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    await ui.click(await screen.findByRole("button", { name: "保存修改" }));
    expect(await screen.findByText(/保存失败，请重试/)).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "Close" }));
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    expect(screen.queryByText(/保存失败，请重试/)).toBeNull();
  });

  it("登记支出：提交即入账（OUT / OPERATING_EXPENSE）", async () => {
    mockOptionSets();
    resolveMockOnce(vi.mocked(cashflowsApi.create), { id: 61 });
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    // 收支改为分段控件后，科目从第 3 个下拉前移到第 2 个
    await pickSelect(modal, 1, /房租/);
    await ui.type(modal.querySelector("#amount") ?? modal, "3000.00");
    await ui.type(modal.querySelector("#note") ?? modal, "10 月工作室房租");
    await ui.click(screen.getByRole("button", { name: /登记入账/ }));
    await waitFor(() => expect(vi.mocked(cashflowsApi.create)).toHaveBeenCalled());
    expect(vi.mocked(cashflowsApi.create).mock.calls[0][1]).toMatch(/^[0-9a-f]{32}$/);
    const payload = vi.mocked(cashflowsApi.create).mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      pool_id: 1,
      direction: "OUT",
      accounting_attribute: "OPERATING_EXPENSE",
      category: "房租",
      amount: "3000.00",
    });
  });

  it("流水列表拉取失败时禁用记一笔入口并展示错误重试", async () => {
    mockOptionSets();
    vi.mocked(studioExpensesApi.summary).mockRejectedValue(new Error("流水读取失败"));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const recordBtn = await screen.findByRole("button", { name: /记一笔/ });
    await waitFor(() => expect(recordBtn).toBeDisabled());
    expect(screen.getByText(/流水读取失败/)).toBeInTheDocument();
  });

  it("切换科目请求失败时隐藏旧流水，重试后显示当前结果", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    vi.mocked(studioExpensesApi.summary).mockRejectedValueOnce(new Error("筛选读取失败"));
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("日用", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText(/筛选读取失败/)).toBeVisible();
    expect(screen.queryByText("CF-001")).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.getByText("工作室收支数据不可用，请点击重新加载")).toBeInTheDocument();
    vi.mocked(studioExpensesApi.summary).mockResolvedValueOnce(studioExpenseSummary([expenseFlows[1]] as never));
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CF-002")).toBeInTheDocument();
    expect(screen.queryByText("CF-001")).toBeNull();
    expect(vi.mocked(studioExpensesApi.summary)).toHaveBeenLastCalledWith(expect.objectContaining({ category: "日用" }));
  });

  it("登记收入：IN / SELF_REVENUE，同样自动入账", async () => {
    mockOptionSets();
    resolveMockOnce(vi.mocked(cashflowsApi.create), { id: 62 });
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");
    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    await pickDirection(modal, "收入");
    await pickSelect(modal, 1, /货款/);
    await ui.type(modal.querySelector("#amount") ?? modal, "800.00");
    await ui.click(screen.getByRole("button", { name: /登记入账/ }));
    await waitFor(() => expect(vi.mocked(cashflowsApi.create)).toHaveBeenCalled());
    const payload = vi.mocked(cashflowsApi.create).mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      pool_id: 1,
      direction: "IN",
      accounting_attribute: "SELF_REVENUE",
      category: "studio_income_item_01",
      amount: "800.00",
    });
  });

  it("旧筛选请求后到不覆盖新筛选结果（请求竞态保护）", async () => {
    // 第一次（全部科目）请求卡住，第二次（切到「房租」）立即返回新数据；
    // 随后 resolve 第一次旧请求——若没有序号保护，旧数据会覆盖新数据。
    type SummaryResponse = Awaited<ReturnType<typeof studioExpensesApi.summary>>;
    let resolveFirst!: (value: SummaryResponse) => void;
    const first = new Promise<SummaryResponse>((resolve) => {
      resolveFirst = resolve;
    });
    const freshFlows = [{ ...expenseFlows[0], id: 99, flow_no: "CF-NEW", category: "新科目的流水" }];
    vi.mocked(studioExpensesApi.summary)
      .mockImplementationOnce(() => first)
      .mockResolvedValueOnce(
        studioExpenseSummary(freshFlows as never, { expense: "1.00", net: "-1.00", count: 1 }),
      );
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    // 等第二次请求（切科目）完成，显示新数据。
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByTitle("房租"));
    await screen.findByText("新科目的流水");

    // 旧请求此时才返回：不得覆盖新筛选结果。
    resolveFirst(studioExpenseSummary(expenseFlows as never, { expense: "3000.00" }));
    await waitFor(() => expect(screen.getByText("新科目的流水")).toBeInTheDocument());
    // 旧数据的两行不应出现——若旧响应覆盖了新结果，这里就会失败。
    expect(document.querySelector('tr[data-row-key="51"]')).toBeNull();
    expect(document.querySelector('tr[data-row-key="52"]')).toBeNull();
  });

});
