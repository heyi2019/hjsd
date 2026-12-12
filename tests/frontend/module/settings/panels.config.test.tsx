/** 业务提醒与分润规则配置面板。 */
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { BusinessReminderSettingsPanel } from "@/settings/config_center/business_rules/reminders/BusinessReminderSettingsPanel";
import { CompanyProfitSettingsPanel } from "@/settings/config_center/business_rules/profit_rules/CompanyProfitSettingsPanel";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";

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
vi.mock("@/shared/api/stocks.api");;

describe("BusinessReminderSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("库存预警可编辑并保存绿色和黄色天数上限", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByRole("spinbutton", { name: "绿色上限天数" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "黄色上限天数" }), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "inventory_age_green_max", label: "10" }, { value: "inventory_age_yellow_max", label: "20" }]),
    })));
  });

  it("库存预警黄色上限不大于绿色上限时禁止保存", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByRole("spinbutton", { name: "绿色上限天数" }), { target: { value: "30" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "黄色上限天数" }), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    expect(await screen.findByText("黄色上限须大于绿色上限")).toBeVisible();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });

  it("库存提醒天数设为选填时可以清空并保存", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "inventory_aging_days", label: "7" }] } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{ field_key: "inventoryAgingDays", label: "提醒天数", is_active: true, required: false, field_type: "NUMBER" }] as never);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const input = await screen.findByRole("spinbutton", { name: "库存提醒天数" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "inventory_aging_days", label: "UNSET" }]),
    })));
  });

  it("业务提醒编辑取消后恢复原配置", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "inventory_aging_days", label: "7" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{ field_key: "inventoryAgingDays", label: "提醒天数", is_active: true, required: true, field_type: "NUMBER" }] as never);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const input = await screen.findByRole("spinbutton", { name: "库存提醒天数" });
    expect(input).toBeDisabled();
    fireEvent.click(edit);
    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(input).toHaveValue("7");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });

  it("业务提醒不再显示分润起算日期", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    await screen.findByRole("button", { name: "编辑" });
    expect(screen.queryByLabelText("分润起算日期")).not.toBeInTheDocument();
  });

  it("保存业务提醒时保留分润规则中的起算日期", async () => {
    const options = [{ value: "profit_start_date", label: "2026-10-16" }, { value: "inventory_aging_days", label: "7" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const button = await screen.findByRole("button", { name: "保存配置" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "profit_start_date", label: "2026-10-16" }]), expected_options: options,
    })));
  });

  it("分润起算日期的说明通过问号展示", async () => {
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    const help = await screen.findByRole("button", { name: "分润起算日期说明" });
    const explanation = "按订单售出日期判断；此前订单无需配置分润，留空表示不限。";
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();
    fireEvent.click(help);
    expect(await screen.findByText(explanation)).toBeVisible();
    expect(profitAllocationApi.updateStartDate).not.toHaveBeenCalled();
  });

  it("保存分润起算日期时保留已有提醒配置", async () => {
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    vi.mocked(profitAllocationApi.updateStartDate).mockResolvedValue({ start_date: "2026-10-16" });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    const input = await screen.findByLabelText("分润起算日期");
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: "2026-10-16" } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(profitAllocationApi.updateStartDate).toHaveBeenCalledWith("2026-10-16", null));
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });

  it("起算日期发生并发冲突后须重新加载才能保存", async () => {
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValueOnce({ start_date: null }).mockResolvedValue({ start_date: "2026-10-17" });
    vi.mocked(profitAllocationApi.updateStartDate).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "分润起算日期已被修改，请刷新后重试" } } });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    const button = await screen.findByRole("button", { name: "保存起算日期" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("分润起算日期已被修改，请刷新后重试")).toBeInTheDocument();
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByLabelText("分润起算日期")).toHaveValue("2026-10-17"));
    expect(button).toBeEnabled();
  });

  it("业务提醒保存失败后保留草稿，允许修改后直接重试", async () => {
    const options = [{ value: "inventory_aging_days", label: "7" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce(new Error("网络暂时不可用")).mockResolvedValueOnce({} as never);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const input = await screen.findByRole("spinbutton", { name: "库存提醒天数" });
    const save = screen.getByRole("button", { name: "保存配置" });
    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.click(save);
    expect(await screen.findByText("网络暂时不可用")).toBeVisible();
    expect(input).toHaveValue("12");
    expect(input).toBeEnabled();
    expect(save).toBeEnabled();
    expect(screen.queryByRole("button", { name: "重新加载" })).toBeNull();
    fireEvent.change(input, { target: { value: "13" } });
    fireEvent.click(save);
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenLastCalledWith("BUSINESS_OVERVIEW_REMINDERS", {
      options: expect.arrayContaining([{ value: "inventory_aging_days", label: "13" }]), expected_options: options,
    }));
    expect(await screen.findByRole("button", { name: "编辑" })).toBeEnabled();
  });

  it("业务提醒发生并发冲突后须重新加载才能保存", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "提醒配置已被修改，请刷新后重试" } } });
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const button = await screen.findByRole("button", { name: "保存配置" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByText("提醒配置已被修改，请刷新后重试")).toBeInTheDocument();
    await act(async () => { fireEvent.submit(button.closest("form")!); });
    expect(optionSetsApi.update).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("业务提醒读取失败时锁定保存按钮并提供重试入口（L1659）", async () => {
    let resolveFields!: (value: Awaited<ReturnType<typeof orderFormFieldsApi.list>>) => void;
    vi.mocked(orderFormFieldsApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveFields = resolve; }));
    const consoleError = vi.spyOn(console, "error");
    vi.mocked(optionSetsApi).get.mockRejectedValue(new Error("提醒配置读取失败"));
    const { container } = renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });

    // 错误态可见，不应误导用户为「已加载可编辑」
    expect(await screen.findByText(/提醒配置读取失败/)).toBeInTheDocument();
    expect(container.querySelector("form")).toBeInTheDocument();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(consoleError).not.toHaveBeenCalledWith(expect.stringContaining("Instance created by `useForm`"));
    consoleError.mockRestore();
    await act(async () => { resolveFields([]); });
    // 读取失败时保存按钮被禁用，避免用默认值覆盖真实配置
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    // 保留重试入口，重试成功后恢复可编辑
    expect(screen.getByRole("button", { name: /重新加载/ })).toBeInTheDocument();
  });

  it("业务提醒正常加载后保存按钮可用（L1659 反向保障）", async () => {
    vi.mocked(optionSetsApi).get.mockResolvedValue({
      options: [{ value: "inventory_aging_days", label: "7" }, { value: "profit_notifications_enabled", label: "1" }],
    } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      { field_key: "inventoryAgingDays", label: "提醒天数", is_active: true, required: true, field_type: "NUMBER" },
      { field_key: "profitNotificationsEnabled", label: "分润", is_active: false, required: false, field_type: "BOOLEAN" },
    ] as never);
    vi.mocked(optionSetsApi).update.mockResolvedValue(undefined as never);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });

    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    expect(await screen.findByText("库存提醒")).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: "待配置提醒" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /保存配置/ }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "profit_pending_enabled", label: "1" }, { value: "profit_allocated_enabled", label: "1" }, { value: "profit_modified_enabled", label: "1" }]),
    })));
  });

  it("提醒设置保存与重新读取期间防止重复提交", async () => {
    let finishUpdate!: () => void;
    let finishReload!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    const config = { options: [{ value: "inventory_aging_days", label: "7" }] } as never;
    vi.mocked(optionSetsApi.get).mockResolvedValueOnce(config)
      .mockReturnValueOnce(new Promise((resolve) => { finishReload = resolve; }));
    vi.mocked(optionSetsApi.update).mockReturnValueOnce(new Promise((resolve) => { finishUpdate = () => resolve(undefined as never); }));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const button = await screen.findByRole("button", { name: "保存配置" });
    await waitFor(() => expect(button).toBeEnabled());
    const form = button.closest("form")!;
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledTimes(1));
    expect(button).toBeDisabled();
    await act(async () => finishUpdate());
    await waitFor(() => expect(optionSetsApi.get).toHaveBeenCalledTimes(2));
    expect(button).toBeDisabled();
    await act(async () => { fireEvent.submit(form); });
    expect(optionSetsApi.update).toHaveBeenCalledTimes(1);
    await act(async () => finishReload(config));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  });
});

describe("CompanyProfitSettingsPanel", () => {
  it("分润规则并发修改后保留草稿并要求重新选择规则", async () => {
    vi.clearAllMocks();
    const original = { id: 2, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" };
    vi.mocked(profitAllocationApi.rules).mockResolvedValueOnce([original]).mockResolvedValue([{ ...original, profit_rate: "35.00" }]);
    vi.mocked(profitAllocationApi.updateRule).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "分润规则已被修改，请重新加载后编辑" } } });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑规则二" }));
    const profit = await screen.findByRole("spinbutton", { name: "盈利时公司比例" });
    fireEvent.change(profit, { target: { value: "30" } });
    await act(async () => { fireEvent.submit(profit.closest("form")!); });
    expect(await screen.findByText("分润规则已被修改，请重新加载后编辑")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "编辑规则二" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await screen.findByText(/盈利公司 35.00%/);
    expect(profit).toHaveValue("30.00");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "编辑规则二" }));
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("保存规则期间不能切换到另一条规则", async () => {
    vi.clearAllMocks();
    const rules = [
      { id: 1, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null },
      { id: 2, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" },
    ];
    vi.mocked(profitAllocationApi.rules).mockResolvedValue(rules);
    let finishSave!: (value: typeof rules[1]) => void;
    vi.mocked(profitAllocationApi.updateRule).mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑规则二" }));
    await act(async () => { fireEvent.submit(screen.getByLabelText("开始日期").closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "编辑规则一" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增有效期" })).toBeDisabled();
    await act(async () => finishSave(rules[1]));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑规则一" })).toBeEnabled());
  });

  it("按有效期配置分润规则并可新增后续比例", async () => {
    vi.clearAllMocks();
    const rules = [
      { id: 1, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null },
      { id: 2, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" },
    ];
    vi.mocked(profitAllocationApi.rules).mockResolvedValue(rules);
    vi.mocked(profitAllocationApi.updateRule).mockResolvedValue({ ...rules[1], ends_on: "2026-12-31" });
    vi.mocked(profitAllocationApi.createRule).mockResolvedValue({ id: 3, rule_type: "profit_allocation_rule_02", starts_on: "2027-01-01", ends_on: null, profit_rate: "25.00", loss_rate: "50.00" });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    expect((await screen.findByText("2026-09-30")).closest("div")).toHaveTextContent("规则一 · 不限开始 至 2026-09-30");
    fireEvent.click(screen.getByRole("button", { name: "编辑规则二" }));
    const profit = await screen.findByRole("spinbutton", { name: "盈利时公司比例" });
    const loss = screen.getByRole("spinbutton", { name: "亏损时公司比例" });
    expect(profit).toHaveValue("40.00");
    expect(loss).toHaveValue("50.00");
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-12-31" } });
    fireEvent.keyDown(screen.getByLabelText("结束日期"), { key: "Enter", code: "Enter" });
    await act(async () => { fireEvent.submit(profit.closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledWith(2, {
      rule_type: "profit_allocation_rule_02", starts_on: "2026-10-01", ends_on: "2026-12-31", profit_rate: "40", loss_rate: "50",
    }, { rule_type: "profit_allocation_rule_02", starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" }));
    fireEvent.click(screen.getByRole("button", { name: "新增有效期" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2027-01-01" } });
    fireEvent.keyDown(screen.getByLabelText("开始日期"), { key: "Enter", code: "Enter" });
    fireEvent.change(screen.getByRole("spinbutton", { name: "盈利时公司比例" }), { target: { value: "25" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "亏损时公司比例" }), { target: { value: "50" } });
    await act(async () => { fireEvent.submit(screen.getByLabelText("开始日期").closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.createRule).toHaveBeenCalledWith({
      rule_type: "profit_allocation_rule_02", starts_on: "2027-01-01", ends_on: null, profit_rate: "25", loss_rate: "50",
    }));
  });
});
