/** 业务提醒与分润规则配置面板。 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { appMessage } from "@/shared/ui/appFeedback";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { auditApi } from "@/shared/api/reports.api";
import { reminderBackup } from "@/settings/config_center/business_rules/reminders/reminderBackup";
import { DEFAULT_BUSINESS_REMINDER_CONFIG } from "@/settings/config_center/business_rules/reminders/businessReminderConfig";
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

  it("业务提醒按类型对齐触发条件、最新消息和置顶，切换逾期提醒不改变其他偏好", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel section="business-reminders" />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const grid = within(screen.getByRole("table", { name: "业务提醒设置" }));
    expect(grid.getAllByRole("columnheader").map(cell => cell.textContent))
      .toEqual(["提醒类型", "触发条件", "接收对象与频率", "启用", "最新消息", "已读后展示", "默认置顶", "配置"]);
    const overdue = grid.getByRole("switch", { name: "逾期提醒" });
    expect(overdue).toBeDisabled();
    fireEvent.click(edit);
    const showRead = grid.getByRole("switch", { name: "已修改已读后展示" });
    expect(showRead).not.toBeChecked();
    expect(grid.getByRole("switch", { name: "库存超期已读后展示" })).toBeChecked();
    fireEvent.click(showRead);
    expect(showRead).toBeChecked();
    fireEvent.click(grid.getByRole("switch", { name: "已修改提醒" }));
    expect(grid.getByRole("switch", { name: "分润已取消提醒" })).toBeChecked();
    fireEvent.click(grid.getByLabelText("待配置规则与模板"));
    fireEvent.change(grid.getByLabelText("待配置消息正文"), { target: { value: "订单 {编号}" } });
    expect(grid.getByText("订单 HS0001")).toBeVisible();
    fireEvent.click(overdue);
    expect(overdue).not.toBeChecked();
    expect(grid.getByRole("switch", { name: "逾期提醒显示在最新消息" })).toBeChecked();
    expect(grid.getByRole("switch", { name: "待配置置顶" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(overdue).toBeChecked();
  });

  it("保存分润通知模板与自动已读时保留未展开的资金消息规则", async () => {
    const options = [{ value: "notify_proof", label: JSON.stringify({ visible: false }) }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel section="business-reminders" />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.click(screen.getByLabelText("待配置规则与模板"));
    fireEvent.change(screen.getByLabelText("待配置消息正文"), { target: { value: "分润 {编号}" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "入库操作人" }));
    expect(screen.getByRole("checkbox", { name: "售出操作人" })).toBeChecked();
    fireEvent.click(screen.getByRole("switch", { name: "分润完成后自动已读" }));
    fireEvent.click(screen.getByRole("switch", { name: "待配置已读后展示" }));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", {
      expected_options: options, options: expect.arrayContaining([...options,
        { value: "notify_profit_pending", label: JSON.stringify({ body: "分润 {编号}", audience: ["default", "owner"], autoRead: true, showRead: false }) }]),
    }));
  });

  it("库存预警按在库天数预览三段边界，错误草稿不显示无效区间，取消恢复已存值", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel section="inventory-alerts" />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const preview = () => screen.getByRole("group", { name: "库存预警范围" });
    expect(preview()).toHaveTextContent("0–7 天");
    expect(preview()).toHaveTextContent("8–30 天");
    expect(preview()).toHaveTextContent("31 天起");
    fireEvent.click(edit);
    const green = screen.getByRole("spinbutton", { name: "绿色上限天数" });
    fireEvent.change(green, { target: { value: "30" } });
    expect(screen.queryByRole("group", { name: "库存预警范围" })).toBeNull();
    fireEvent.change(green, { target: { value: "0" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "黄色上限天数" }), { target: { value: "1" } });
    expect(within(preview()).getByText("0 天")).toBeVisible();
    expect(within(preview()).getByText("1 天")).toBeVisible();
    expect(within(preview()).getByText("2 天起")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(preview()).toHaveTextContent("8–30 天");
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });

  it("配置导入及恢复默认先预览，取消不写入，保存携带原配置版本", async () => {
    const options = [{ value: "inbox_title", label: "原标题" }, { value: "profit_start_date", label: "2025-10-01" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "恢复默认" }));
    fireEvent.click(screen.getByText("载入草稿"));
    expect(screen.getByLabelText("消息标题")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByLabelText("消息标题")).toHaveValue("原标题");
    const text = reminderBackup({ ...DEFAULT_BUSINESS_REMINDER_CONFIG, inboxTitle: "新标题", autoReadInventory: true, profitStartDate: "2026-10-01" });
    fireEvent.change(screen.getByLabelText("选择配置文件"), { target: { files: [{ size: text.length, text: async () => text }] } });
    expect(await screen.findByText(/原标题 → 新标题/)).toBeVisible();
    expect(screen.getByLabelText("消息标题")).toHaveValue("原标题");
    fireEvent.click(screen.getByText("载入草稿"));
    expect(screen.getByLabelText("消息标题")).toHaveValue("新标题");
    expect(optionSetsApi.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", {
      expected_options: options, options: expect.arrayContaining([...JSON.parse(text).options, options[1]]),
    }));
  });

  it("修改历史仅查询业务提醒并显示审计前后差异", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(auditApi.list).mockResolvedValue({ total: 1, items: [{ id: 1, actor_display_name: "操作员甲",
      before: { options: [{ value: "inventory_aging_days", label: "7" }] },
      after: { options: [{ value: "inventory_aging_days", label: "21" }] } }] });
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "修改历史" }));
    fireEvent.click(await screen.findByText(/操作员甲/));
    expect(screen.getByText(/库存提醒天数.*7 → 21/)).toBeVisible();
    expect(auditApi.list).toHaveBeenCalledWith({ option_set_codes: "BUSINESS_OVERVIEW_REMINDERS", limit: 20 });
  });

  it("关闭最新消息显示后暂停置顶，恢复显示时保留原偏好", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const pin = screen.getByRole("switch", { name: "待配置置顶" });
    expect(pin).toBeDisabled();
    fireEvent.click(edit);
    const visible = screen.getByRole("switch", { name: "待配置显示在最新消息" });
    expect(pin).toHaveAttribute("aria-checked", "true");
    fireEvent.click(visible);
    expect(pin).toBeDisabled();
    expect(pin).toHaveAttribute("aria-checked", "false");
    fireEvent.click(visible);
    expect(pin).toBeEnabled();
    expect(pin).toHaveAttribute("aria-checked", "true");
  });

  it("库存预警可编辑并保存绿色和黄色天数上限", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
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
    fireEvent.change(screen.getByRole("spinbutton", { name: "绿色上限天数" }), { target: { value: "10" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "黄色上限天数" }), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "inventory_age_green_max", label: "10" }, { value: "inventory_age_yellow_max", label: "20" }]),
    })));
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

  it("保存分期当天和押金未退提醒以及接收范围", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText("库存金额上限"), { target: { value: "1200.25" } });
    fireEvent.change(screen.getByLabelText("回收库存提醒天数"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("库存重复提醒间隔"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("分期提前天数"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("押金逾期天数"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("消息标题"), { target: { value: "待办消息" } });
    fireEvent.click(screen.getByLabelText("显示动作编码"));
    fireEvent.click(screen.getByLabelText("押金仅登记人"));
    fireEvent.click(screen.getByLabelText("库存出库后"));
    fireEvent.click(screen.getByLabelText("分期当期结清后（含减免）"));
    fireEvent.click(screen.getByLabelText("押金余额归零后"));
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "inbox_title", label: "待办消息" }, { value: "audit_action_code", label: "1" },
        { value: "inventory_cost_limit", label: "1200.25" }, { value: "inventory_hs_days", label: "10" },
        { value: "inventory_repeat_days", label: "2" }, { value: "installment_due_days", label: "0" },
        { value: "deposit_overdue_days", label: "3" }, { value: "auto_read_inventory", label: "1" }, { value: "auto_read_installment", label: "1" }, { value: "auto_read_deposit", label: "1" },
        { value: "deposit_creator_only", label: "1" }]),
    })));
  });

  it("保存业务提醒时保留分润规则中的起算日期", async () => {
    const options = [{ value: "profit_start_date", label: "2026-10-16" }, { value: "inventory_aging_days", label: "7" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue({} as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<BusinessReminderSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    expect(screen.queryByLabelText("分润起算日期")).not.toBeInTheDocument();
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const button = await screen.findByRole("button", { name: "保存配置" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_OVERVIEW_REMINDERS", expect.objectContaining({
      options: expect.arrayContaining([{ value: "profit_start_date", label: "2026-10-16" }]), expected_options: options,
    })));
  });

  it("保存分润起算日期时保留已有提醒配置", async () => {
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    vi.mocked(profitAllocationApi.updateStartDate).mockResolvedValue({ start_date: "2026-10-16" });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    const help = await screen.findByRole("button", { name: "分润起算日期说明" });
    expect(screen.getByText("留空时，历史订单也会检查分润配置。")).toBeVisible();
    const explanation = "售出订单按有效售出日期判断，最终取消且净利润非零的订单按取消日期判断。起算日之前的订单无需配置分润，仍可手动分润。";
    expect(screen.queryByText(explanation)).not.toBeInTheDocument();
    fireEvent.click(help);
    expect(await screen.findByText(explanation)).toBeVisible();
    expect(profitAllocationApi.updateStartDate).not.toHaveBeenCalled();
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
    fireEvent.change(input, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(input).toHaveValue("7");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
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
  it("盈利和亏损独立编辑有效期与规则，切换方向不带入另一边的比例或日期空档", async () => {
    vi.clearAllMocks();
    const shared = { id: 1, direction: "BOTH" as const, rule_type: "profit_allocation_rule_01" as const,
      starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null };
    const loss = { id: 3, direction: "LOSS" as const, rule_type: "profit_allocation_rule_02" as const,
      starts_on: "2026-10-01", ends_on: null, profit_rate: null, loss_rate: "60.00" };
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([shared, loss, {
      ...loss, id: 2, direction: "PROFIT", starts_on: "2026-12-01", profit_rate: "35.00", loss_rate: null,
    }]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    vi.mocked(profitAllocationApi.updateRule).mockResolvedValue(loss);
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    expect(await screen.findByText(/盈利公司 35.00%/)).toBeVisible();
    expect(screen.getByText(/盈利规则1 ·/)).toBeVisible();
    expect(screen.getByText(/盈利规则2 ·/)).toBeVisible();
    fireEvent.click(screen.getByText("亏损分配"));
    expect(await screen.findByText(/亏损公司 60.00%/)).toBeVisible();
    expect(screen.queryByText(/盈利公司/)).toBeNull();
    expect(screen.getByText(/亏损规则1 ·/)).toBeVisible();
    expect(screen.getByText(/亏损规则2 ·/)).toBeVisible();
    expect(screen.queryByText(/盈利规则/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑亏损规则2" }));
    expect(await screen.findByText("亏损规则2")).toBeVisible();
    const rate = await screen.findByRole("spinbutton", { name: "亏损时公司比例" });
    expect(screen.queryByLabelText("盈利时公司比例")).toBeNull();
    fireEvent.change(rate, { target: { value: "70" } });
    fireEvent.submit(rate.closest("form")!);
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledWith(3,
      expect.objectContaining({ direction: "LOSS", loss_rate: "70", profit_rate: null }),
      expect.objectContaining({ direction: "LOSS", loss_rate: "60.00" })));
    expect(screen.queryByText("分润规则有效期有空档")).toBeNull();
  });

  it("编辑分润规则出现日期断档时先确认，返回修改保留草稿，继续保存只提交一次", async () => {
    vi.clearAllMocks();
    const rules = [
      { id: 2, direction: "BOTH" as const, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" },
      { id: 1, direction: "BOTH" as const, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null },
    ];
    vi.mocked(profitAllocationApi.rules).mockResolvedValue(rules);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    vi.mocked(profitAllocationApi.updateRule).mockResolvedValue({ ...rules[0], starts_on: "2026-10-05" });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑盈利规则2" }));
    const date = await screen.findByLabelText("开始日期");
    fireEvent.change(date, { target: { value: "2026-10-05" } });
    fireEvent.keyDown(date, { key: "Enter", code: "Enter" });
    fireEvent.submit(date.closest("form")!);
    expect(await screen.findByText("2026年10月1日至2026年10月4日")).toBeVisible();
    expect(profitAllocationApi.updateRule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "返回修改" }));
    await waitFor(() => expect(date).toBeEnabled());
    expect(date).toHaveValue("2026-10-05");
    expect(profitAllocationApi.updateRule).not.toHaveBeenCalled();
    fireEvent.submit(date.closest("form")!);
    const confirm = await screen.findByRole("button", { name: "继续保存" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledTimes(1));
    expect(profitAllocationApi.updateRule).toHaveBeenCalledWith(2, expect.objectContaining({ starts_on: "2026-10-05" }),
      expect.objectContaining({ starts_on: "2026-10-01" }));
  });

  it("新增有效期只提示中间缺少的日期，覆盖跨年和闰日", async () => {
    vi.clearAllMocks();
    const first = { id: 1, direction: "BOTH" as const, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2027-12-30", profit_rate: null, loss_rate: null };
    vi.mocked(profitAllocationApi.rules).mockResolvedValue([first, { ...first, id: 2, starts_on: "2028-03-01", ends_on: null }]);
    vi.mocked(profitAllocationApi.startDate).mockResolvedValue({ start_date: null });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    await screen.findByText("2027-12-30");
    fireEvent.click(screen.getByRole("button", { name: "新增有效期" }));
    for (const [label, value] of [["开始日期", "2028-01-02"], ["结束日期", "2028-02-28"]]) {
      const input = screen.getByLabelText(label);
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter", code: "Enter" });
    }
    fireEvent.submit(screen.getByLabelText("开始日期").closest("form")!);
    expect(await screen.findByText("2027年12月31日至2028年1月1日")).toBeVisible();
    expect(screen.getByText("2028年2月29日")).toBeVisible();
    expect(profitAllocationApi.createRule).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续保存" }));
    await waitFor(() => expect(profitAllocationApi.createRule).toHaveBeenCalledTimes(1));
  });

  it("分润规则并发修改后保留草稿并要求重新选择规则", async () => {
    vi.clearAllMocks();
    const original = { id: 2, direction: "BOTH" as const, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" };
    vi.mocked(profitAllocationApi.rules).mockResolvedValueOnce([original]).mockResolvedValue([{ ...original, profit_rate: "35.00" }]);
    vi.mocked(profitAllocationApi.updateRule).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "分润规则已被修改，请重新加载后编辑" } } });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑盈利规则2" }));
    const profit = await screen.findByRole("spinbutton", { name: "盈利时公司比例" });
    fireEvent.change(profit, { target: { value: "30" } });
    await act(async () => { fireEvent.submit(profit.closest("form")!); });
    expect(await screen.findByText("分润规则已被修改，请重新加载后编辑")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "编辑盈利规则2" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await screen.findByText(/盈利公司 35.00%/);
    expect(profit).toHaveValue("30.00");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "编辑盈利规则2" }));
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("保存规则期间不能切换到另一条规则", async () => {
    vi.clearAllMocks();
    const rules = [
      { id: 1, direction: "BOTH" as const, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null },
      { id: 2, direction: "BOTH" as const, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" },
    ];
    vi.mocked(profitAllocationApi.rules).mockResolvedValue(rules);
    let finishSave!: (value: typeof rules[1]) => void;
    vi.mocked(profitAllocationApi.updateRule).mockReturnValueOnce(new Promise((resolve) => { finishSave = resolve; }));
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑盈利规则2" }));
    await act(async () => { fireEvent.submit(screen.getByLabelText("开始日期").closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "编辑盈利规则1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增有效期" })).toBeDisabled();
    await act(async () => finishSave(rules[1]));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑盈利规则1" })).toBeEnabled());
  });

  it("按有效期配置分润规则并可新增后续比例", async () => {
    const notice = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
    onTestFinished(() => notice.mockRestore());
    vi.clearAllMocks();
    const rules = [
      { id: 1, direction: "BOTH" as const, rule_type: "profit_allocation_rule_01" as const, starts_on: null, ends_on: "2026-09-30", profit_rate: null, loss_rate: null },
      { id: 2, direction: "BOTH" as const, rule_type: "profit_allocation_rule_02" as const, starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" },
    ];
    vi.mocked(profitAllocationApi.rules).mockResolvedValue(rules);
    vi.mocked(profitAllocationApi.updateRule).mockResolvedValue({ ...rules[1], ends_on: "2026-12-31" });
    vi.mocked(profitAllocationApi.createRule).mockResolvedValue({ id: 3, direction: "PROFIT", rule_type: "profit_allocation_rule_02", starts_on: "2027-01-01", ends_on: null, profit_rate: "25.00", loss_rate: null });
    renderLight(<CompanyProfitSettingsPanel />, { user: "admin" });
    expect((await screen.findByText("2026-09-30")).closest("div")).toHaveTextContent("盈利规则1 · 不限开始 至 2026-09-30");
    fireEvent.click(screen.getByRole("button", { name: "编辑盈利规则2" }));
    const profit = await screen.findByRole("spinbutton", { name: "盈利时公司比例" });
    expect(screen.queryByRole("spinbutton", { name: "亏损时公司比例" })).toBeNull();
    expect(screen.getByText("留空则不限开始日期")).toBeVisible();
    expect(screen.getByText("留空则长期有效")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "开始日期说明" }));
    expect(await screen.findByText("从当天起生效，留空则不设起点。亏损看入库日期，盈利或持平看出库日期。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "结束日期说明" }));
    expect(await screen.findByText("截至当天仍有效，留空则不设终点。亏损看入库日期，盈利或持平看出库日期。")).toBeVisible();
    expect(profitAllocationApi.updateRule).not.toHaveBeenCalled();
    expect(profit).toHaveValue("40.00");
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-12-31" } });
    fireEvent.keyDown(screen.getByLabelText("结束日期"), { key: "Enter", code: "Enter" });
    await act(async () => { fireEvent.submit(profit.closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.updateRule).toHaveBeenCalledWith(2, {
      direction: "PROFIT", rule_type: "profit_allocation_rule_02", starts_on: "2026-10-01", ends_on: "2026-12-31", profit_rate: "40", loss_rate: null,
    }, { direction: "BOTH", rule_type: "profit_allocation_rule_02", starts_on: "2026-10-01", ends_on: null, profit_rate: "40.00", loss_rate: "50.00" }));
    fireEvent.click(screen.getByRole("button", { name: "新增有效期" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2027-01-01" } });
    fireEvent.keyDown(screen.getByLabelText("开始日期"), { key: "Enter", code: "Enter" });
    fireEvent.change(screen.getByRole("spinbutton", { name: "盈利时公司比例" }), { target: { value: "25" } });
    await act(async () => { fireEvent.submit(screen.getByLabelText("开始日期").closest("form")!); });
    await waitFor(() => expect(profitAllocationApi.createRule).toHaveBeenCalledWith({
      direction: "PROFIT", rule_type: "profit_allocation_rule_02", starts_on: "2027-01-01", ends_on: null, profit_rate: "25", loss_rate: null,
    }));
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2));
    expect(notice).toHaveBeenLastCalledWith("分润规则已保存");
  });
});
