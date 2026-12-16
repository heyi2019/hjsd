/** StudioExpensePanel：工作室支出登记。 */
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { StudioExpensePanel } from "@/finance/studio/StudioExpensePanel";
import { useStudioLedger } from "@/finance/studio/useStudioLedger";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { BusinessPeriodProvider, useBusinessPeriod } from "@/shared/state/businessPeriod";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { OPTION_SET_SEED, seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";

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

describe("StudioExpensePanel：工作室支出", () => {
  it("手机工作室营业期间和科目收在筛选中，展开后仅手工流水可编辑删除", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([
      { ...expenseFlows[0], note: "十月房租", operator: "何一" },
      { ...expenseFlows[1], category: "工资", entry_source: "PAYROLL" },
      { ...expenseFlows[1], id: 53, flow_no: "CF-003", category: "历史记录", is_reversed: true },
    ] as never, { income: "0.00", expense: "3100.00", net: "-3100.00" }));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = within((await screen.findByText("房租")).closest("tr")!);
    expect(screen.getByRole("button", { name: "记一笔" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "本期" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "工作室收支科目" })).not.toBeInTheDocument();
    expect(screen.getByText("净额").parentElement).toHaveTextContent("-3,100.00");
    expect(row.getByText("经营主池")).toBeVisible();
    expect(row.getByText("3,000.00").parentElement).toHaveTextContent("-¥3,000.00");
    expect(row.queryByRole("button", { name: /编辑|删除/ })).not.toBeInTheDocument();
    await ui.click(row.getByRole("button", { name: "展开详情" }));
    expect(row.getByText("十月房租")).toBeVisible();
    expect(row.getByRole("button", { name: "复制流水号" })).toBeEnabled();
    for (const name of ["编辑", "删除"]) expect(row.getByRole("button", { name })).toBeEnabled();
    await ui.click(row.getByRole("button", { name: "收起详情" }));
    for (const category of ["工资", "历史记录"]) {
      const other = within(screen.getByText(category).closest("tr")!);
      await ui.click(other.getByRole("button", { name: "展开详情" }));
      expect(other.queryByRole("button", { name: /编辑|删除/ })).not.toBeInTheDocument();
    }
    await ui.click(screen.getByRole("button", { name: /^筛选/ }));
    expect(screen.getByRole("combobox", { name: "工作室收支科目" })).toBeEnabled();
    expect(screen.getByText("全部科目")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "上期" })).toHaveAttribute("aria-pressed", "true"));
    await ui.click(screen.getByRole("button", { name: /^筛选/ }));
    expect(screen.queryByRole("button", { name: "上期" })).not.toBeInTheDocument();
  });

  it("筛选无工作室流水时可清空筛选恢复列表", async () => {
    vi.mocked(studioExpensesApi.summary).mockImplementation(async (params) =>
      params?.category ? studioExpenseSummary([]) : studioExpenseSummary(expenseFlows as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("房租", { selector: ".ant-select-item-option-content" }));
    expect(await screen.findByText("没有符合条件的工作室收支，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空工作室筛选条件" }));
    expect(screen.getByRole("button", { name: "全部" })).toHaveFocus();
    expect(await screen.findByText("CF-001")).toBeVisible();
  });
  it("工作室页面停用或卸载后旧刷新回调不再请求", async () => {
    const { result, rerender, unmount } = renderHook(({ active }) => useStudioLedger({ ready: true, period: null } as never, active), { initialProps: { active: true } });
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenCalled());
    const reload = result.current.reloadCurrent;
    rerender({ active: false });
    const before = vi.mocked(studioExpensesApi.summary).mock.calls.length;
    await act(async () => { await reload(); });
    expect(studioExpensesApi.summary).toHaveBeenCalledTimes(before);
    unmount();
    await act(async () => { await reload(); });
    expect(studioExpensesApi.summary).toHaveBeenCalledTimes(before);
  });
  it("历史冲销流水的科目显示中文", async () => {
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([
      { ...expenseFlows[0], category: "REVERSAL", source: "REVERSAL" },
    ] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr") as HTMLElement;
    expect(within(row).getAllByText("冲销").length).toBeGreaterThan(0);
    expect(within(row).queryByText("REVERSAL")).toBeNull();
  });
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
  it("使用调用方周期时不重复加载周期配置", async () => {
    const periodState = { period: null, startDay: 16, ready: true, error: null, retry: vi.fn(), setPeriod: vi.fn(), useCurrentPeriod: vi.fn(), usePreviousPeriod: vi.fn(), useAllPeriods: vi.fn() };
    renderLight(<StudioExpensePanel pools={pools} periodState={periodState} />, { user: "admin" });
    await screen.findByText("CF-001");
    expect(vi.mocked(optionSetsApi.get).mock.calls.filter(([code]) => code === "BUSINESS_PERIOD")).toHaveLength(0);
  });

  it.each(["登记", "编辑"])("工作室%s时员工目录刷新暂停提交", async (action) => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    if (action === "登记") {
      await screen.findByText("CF-001");
      const record = screen.getByRole("button", { name: "记一笔" });
      await waitFor(() => expect(record).toBeEnabled());
      await ui.click(record);
    }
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

  it("工作室汇总返回空值时提示数据异常并可重试", async () => {
    vi.mocked(studioExpensesApi.summary).mockResolvedValueOnce(null as never)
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
    const net = screen.getByText("净额").parentElement!;
    expect(within(net).getByText("不可用", { exact: true })).toBeVisible();
    const retry = screen.getByRole("button", { name: "重新加载" });
    act(() => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(studioExpensesApi.summary).toHaveBeenCalledTimes(2);
    expect(retry).toHaveClass("ant-btn-loading");
    expect(within(net).getByText("-", { exact: true })).toBeVisible();
    await act(async () => { finish(studioExpenseSummary(expenseFlows as never)); await pending; });
    expect(await screen.findByText("CF-001")).toBeInTheDocument();
    expect(within(net).getByText("0.00", { exact: true })).toBeVisible();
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
        finishOptions({ items: [{ id: 92, code: "STUDIO_EXPENSE_ITEM", label: "工作室支出费用科目", group: "FUND", editable: true, options: [{ value: "房租", label: "房租" }] }, { id: 93, code: "STUDIO_INCOME_ITEM", label: "收入科目", group: "FUND", editable: true, options: [] }] } as never);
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
      expect(optionSetsApi.list).toHaveBeenCalledTimes(1);
      await ui.click(screen.getByRole("button", { name: "重新加载" }));
      expect(await screen.findByText("CF-NEW")).toBeInTheDocument();
      expect(optionSetsApi.list).toHaveBeenCalledTimes(2);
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
  it("历史支出科目删除后仍显示归档名称", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      ...OPTION_SET_SEED.filter(set => !["STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM"].includes(set.code)),
      { code: "STUDIO_EXPENSE_ITEM", options: [] },
      { code: "STUDIO_INCOME_ITEM", options: [{ value: "expense_01", label: "转租收入" }] },
      { code: "OPTION_ITEM_ARCHIVE", options: [{ value: "STUDIO_EXPENSE_ITEM:expense_01", label: "原房租" }] },
    ] } as never);
    vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([
      { ...expenseFlows[0], category: "expense_01" },
      { ...expenseFlows[1], category: "expense_01", direction: "IN" },
    ] as never));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const row = (await screen.findByText("CF-001")).closest("tr")!;
    expect(within(row).getByText("原房租")).toBeInTheDocument();
    const income = screen.getByText("CF-002").closest("tr")!;
    expect(within(income).getByText("转租收入")).toBeInTheDocument();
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
      count_in: 12,
      count_out: 30,
    }));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("房租");

    const statRow = screen.getByText("净额").closest(".ui-amount-count-summary") as HTMLElement;
    const cardOf = (label: string) => within(statRow).getByText(label).parentElement!;
    expect(within(cardOf("收入")).getByText("888.88")).toBeInTheDocument();
    expect(within(cardOf("支出")).getByText("777.77")).toBeInTheDocument();
    expect(within(cardOf("收入")).getByText("12 笔")).toBeInTheDocument();
    expect(within(cardOf("支出")).getByText("30 笔")).toBeInTheDocument();
    expect(within(cardOf("净额")).getByText("111.11")).toBeInTheDocument();
    expect(within(cardOf("笔数")).getByText("42")).toBeInTheDocument();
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

  it("流水列表拉取失败时禁用记一笔入口并展示错误重试", async () => {
    mockOptionSets();
    vi.mocked(studioExpensesApi.summary).mockRejectedValue(new Error("流水读取失败"));
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    const recordBtn = await screen.findByRole("button", { name: /记一笔/ });
    await waitFor(() => expect(recordBtn).toBeDisabled());
    expect(await screen.findByText(/流水读取失败/)).toBeInTheDocument();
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
    expect(screen.queryByText("工作室收支数据不可用，请点击重新加载")).not.toBeInTheDocument();
    vi.mocked(studioExpensesApi.summary).mockResolvedValueOnce(studioExpenseSummary([expenseFlows[1]] as never));
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CF-002")).toBeInTheDocument();
    expect(screen.queryByText("CF-001")).toBeNull();
    expect(vi.mocked(studioExpensesApi.summary)).toHaveBeenLastCalledWith(expect.objectContaining({ category: "日用" }));
  });

  it("筛选失败后切换科目时显示新请求状态而非旧错误", async () => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    vi.mocked(studioExpensesApi.summary).mockRejectedValueOnce(new Error("筛选读取失败"));
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByTitle("日用"));
    expect(await screen.findByText("筛选读取失败")).toBeVisible();

    let finish!: (value: Awaited<ReturnType<typeof studioExpensesApi.summary>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof studioExpensesApi.summary>>>((resolve) => { finish = resolve; });
    vi.mocked(studioExpensesApi.summary).mockReturnValueOnce(pending);
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByTitle("房租"));
    expect(screen.queryByText("筛选读取失败")).not.toBeInTheDocument();
    await act(async () => { finish(studioExpenseSummary([expenseFlows[0]] as never)); await pending; });
    expect(await screen.findByText("CF-001")).toBeVisible();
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
