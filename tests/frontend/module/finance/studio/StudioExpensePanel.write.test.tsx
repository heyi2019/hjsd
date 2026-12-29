import { setupStudioExpenses, ui, pools, TestStudioExpensePanel, mockOptionSets } from "@fixtures/finance/studioExpenseSetup";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import { Form } from "antd";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { studioExpensesApi } from "@/shared/api/studioExpenses.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import { useStudioActions } from "@/finance/studio/useStudioActions";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { appMessage } from "@/shared/ui/appFeedback";
import { studioExpenseSummary } from "@fixtures/shared/api/api-responses";
import { OPTION_SET_SEED } from "@fixtures/shared/seeds/optionSetsSeed";

/** StudioExpensePanel：工作室支出登记。 */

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
vi.mock("@/shared/api/stocks.api");

const expenseFlows = setupStudioExpenses();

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
  it.each(["登记", "编辑"] as const)("工作室收支%s金额为零时提示并阻止提交", async (action) => {
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await screen.findByText("CF-001");
    if (action === "登记") await ui.click(screen.getByRole("button", { name: "记一笔" }));
    else await ui.click(within(screen.getByText("CF-001").closest("tr")!).getByRole("button", { name: "编辑" }));
    const modal = await screen.findByRole("dialog", { name: action === "登记" ? /工作室收支登记/ : /编辑工作室收支/ });
    if (action === "登记") {
      await pickSelect(modal, 0, /经营主池/);
      await pickSelect(modal, 1, /房租/);
    }
    const amount = within(modal).getByLabelText("金额");
    await ui.clear(amount);
    await ui.type(amount, "0.00");
    await ui.click(within(modal).getByRole("button", { name: action === "登记" ? "登记入账" : "保存修改" }));
    expect(await within(modal).findByText("金额必须大于 0")).toBeVisible();
    expect(action === "登记" ? cashflowsApi.create : cashflowsApi.update).not.toHaveBeenCalled();
  });
  it("新建收支使用默认账户，编辑保留原账户", () => {
    const configured = pools.map((pool) => ({ ...pool, is_default: pool.id === 2 }));
    let actions!: ReturnType<typeof useStudioActions>;
    function Probe() {
      actions = useStudioActions({ pools: configured as never });
      return <Form form={actions.registerForm} />;
    }
    renderLight(<Probe />);
    act(() => actions.openRegister());
    expect(actions.registerForm.getFieldValue("pool_id")).toBe(2);
    act(() => actions.openEdit(expenseFlows[0] as never));
    expect(actions.registerForm.getFieldValue("pool_id")).toBe(1);
  });
  it("新增支出带出费用科目的默认项，编辑历史流水不覆盖", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set) => set.code === "STUDIO_EXPENSE_ITEM"
      ? { ...set, options: set.options.map((item) => ({ ...item, is_default: item.value === "日用" })) } : set) } as never);
    clearOptionSetsCache();
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "记一笔" }));
    let dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "科目" }).closest(".ant-select")).toHaveTextContent("日用"));
    await ui.click(within(dialog).getByRole("button", { name: "Close" }));
    const row = (await screen.findByText("CF-001")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dialog).getByRole("combobox", { name: "科目" }).closest(".ant-select")).toHaveTextContent("房租"));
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

  it("登记支出后卸载工作室页面，原请求完成时不再刷新账户或调用保存回调", async () => {
    const refreshFunds = vi.fn().mockResolvedValue(undefined);
    const onSaved = vi.fn();
    vi.mocked(cashflowsApi.create).mockResolvedValueOnce({} as never);
    const { result, unmount } = renderHook(() => useStudioActions({ pools: pools as never, refreshFunds, onSaved }));
    renderLight(<Form form={result.current.registerForm} />);
    let task!: Promise<void>;
    act(() => { task = result.current.submitRegister({ pool_id: 1, direction: "OUT", amount: "100", category: "房租" }); });
    expect(cashflowsApi.create).toHaveBeenCalledTimes(1);
    unmount();
    await task;
    expect(refreshFunds).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("工作室收支保存后不等待列表刷新即可继续操作", async () => {
    let finishRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    const { result } = renderHook(() => useStudioActions({ pools: pools as never, refreshLedger: () => refresh }));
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
    const { result } = renderHook(() => useStudioActions({ pools: pools as never, refreshLedger: async () => { throw new Error("刷新失败"); } }));
    renderLight(<Form form={result.current.registerForm} />);
    await act(async () => result.current.submitRegister({ pool_id: 1, direction: "OUT", amount: "100", category: "房租" }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith("工作室收支已保存，但刷新失败，请手动刷新"));
    expect(result.current.write.error).toBeNull();
    warning.mockRestore();
  });
  it("工作室收支已保存时完成回调失败不误报写入失败", async () => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    const { result } = renderHook(() => useStudioActions({ pools: pools as never, onSaved: () => { throw new Error("回调失败"); } }));
    renderLight(<Form form={result.current.registerForm} />);
    await act(async () => result.current.submitRegister({ pool_id: 1, direction: "OUT", amount: "100", category: "房租" }));
    expect(cashflowsApi.create).toHaveBeenCalledTimes(1);
    expect(result.current.write.error).toBeNull();
    expect(warning).toHaveBeenCalledWith("工作室收支已保存，但后续处理失败，请手动刷新");
    warning.mockRestore();
  });
  it.each([undefined, "INVALID"])("无效收支方向 %s 不得登记工作室流水", async (direction) => {
    const { result } = renderHook(() => useStudioActions({ pools: pools as never }));
    await act(async () => result.current.submitRegister({ pool_id: 1, direction, amount: "100", category: "房租" }));
    expect(cashflowsApi.create).not.toHaveBeenCalled();
    expect(result.current.write.error?.message).toBe("请选择有效的资金流向");
  });
  it.each(["登记", "编辑"])("工作室%s表单提示员工目录错误并可重试", async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof employeesApi.list>>>((resolve) => { finish = resolve; });
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工服务不可用")).mockReturnValueOnce(pending);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    expect(employeesApi.list).not.toHaveBeenCalled();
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

  it("PC 仅显示快捷期间，记一笔保留登记日期选择器", async () => {
    mockOptionSets();
    renderLight(<TestStudioExpensePanel />, { user: "admin" });

    await screen.findByText("房租");
    expect(screen.queryByRole("button", { name: /^筛选/ })).not.toBeInTheDocument();
    expect(screen.getByText("时序").closest(".ui-toolbar-tools")).toBeNull();
    expect(screen.getByRole("button", { name: /记一笔/ }).closest(".ui-toolbar-tools")?.lastElementChild)
      .toBe(screen.getByRole("button", { name: /记一笔/ }));
    expect(screen.queryByLabelText("工作室支出日期区间")).not.toBeInTheDocument();
    const row = within(screen.getByText("CF-001").closest("tr")!);
    await ui.click(row.getByRole("button", { name: "复制流水号" }));
    expect(await navigator.clipboard.readText()).toBe("CF-001");
    expect(row.getByText("3,000.00")).toHaveClass("ui-money--expense");
    await ui.click(screen.getByRole("combobox", { name: "工作室收支科目" }));
    await ui.click(await screen.findByText("房租", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ category: "房租" })));
    await ui.click(screen.getByRole("combobox", { name: "工作室收支方向" }));
    await ui.click(await screen.findByText("收入", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(studioExpensesApi.summary).toHaveBeenLastCalledWith(
      expect.objectContaining({ effective_direction: "IN", category: undefined, offset: 0 }),
    ));

    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    expect(modal.querySelector(".ant-picker")).toBeInTheDocument();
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

  it("启用扩展字段后按总字段数调整登记弹窗栏数", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "STUDIOEXP" ? Array.from({ length: 4 }, (_, index) => ({
      id: 910 + index, order_type_code: scope, field_key: `extra_${index}`, label: `补充${index}`,
      field_type: "TEXT", required: false, is_active: true, sort_order: index, locked: false, is_custom: true, section: "EXTRA",
    })) : []);
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const field = await screen.findByLabelText("补充0");
    expect(field.closest(".business-form-layout-3x5")).not.toBeNull();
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

  it("登记收入使用配置的收入科目", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set) => set.code === "STUDIO_INCOME_ITEM"
      ? { ...set, options: [{ value: "studio_income_item_03", label: "服务收入" }] } : set) } as never);
    resolveMockOnce(vi.mocked(cashflowsApi.create), { id: 800 });
    renderLight(<TestStudioExpensePanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: /记一笔/ }));
    const modal = document.querySelector(".ant-modal-content") as HTMLElement;
    await pickSelect(modal, 0, /经营主池/);
    await pickDirection(modal, "收入");
    await pickSelect(modal, 1, /服务收入/);
    await ui.type(modal.querySelector("#amount") ?? modal, "800.00");
    await ui.click(screen.getByRole("button", { name: /登记入账/ }));
    await waitFor(() => expect(cashflowsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      pool_id: 1, direction: "IN", accounting_attribute: "SELF_REVENUE", category: "studio_income_item_03", amount: "800.00",
    }), expect.anything()));
  });


});

it("复核停用备注后的工作室编辑", async () => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "STUDIOEXP" ? [{
    id: 901, order_type_code: scope, field_key: "note", label: "备注", field_type: "TEXT", required: false,
    is_active: false, sort_order: 5, locked: false, is_custom: false, section: "FINANCE",
  }] : []);
  const existing = { ...expenseFlows[0], note: "原始备注" };
  vi.mocked(studioExpensesApi.summary).mockResolvedValue(studioExpenseSummary([existing] as never));
  resolveMockOnce(vi.mocked(cashflowsApi.update), existing);
  renderLight(<TestStudioExpensePanel />, { user: "admin" });
  const row = (await screen.findByText("CF-001", {}, { timeout: 20000 })).closest("tr") as HTMLElement;
  await ui.click(within(row).getByRole("button", { name: "编辑" }));
  expect(await screen.findByText("编辑工作室收支")).toBeInTheDocument();
  expect(screen.queryByLabelText("备注")).toBeNull();
  const field = screen.getByLabelText("金额");
  await ui.clear(field);
  await ui.type(field, "3200");
  await ui.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() => expect(cashflowsApi.update).toHaveBeenCalled());
  expect(vi.mocked(cashflowsApi.update).mock.calls[0][1].note).toBe("原始备注");
  expect(Number(vi.mocked(cashflowsApi.update).mock.calls[0][1].amount)).toBe(3200);
});
