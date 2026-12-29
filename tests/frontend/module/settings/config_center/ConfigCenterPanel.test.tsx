import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gameTypesApi, sequencesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { poolsApi } from "@/shared/api/pools.api";
import { optionSet, optionSetList } from "@fixtures/shared/api/api-responses";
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
import * as client from "@/shared/api/client";
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { renderLight } from "@fixtures/shared/render";
import { selectedConfigItem } from "@/settings/config_center/useConfigGroups";
import { ConfigCenterPanel } from "@/settings/config_center/ConfigCenterPanel";

const orderTypes = [
  { id: 1, code: "HS", name: "回收", is_active: true },
] as unknown as import("@/shared/api/types/orders").OrderType[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(orderTypesApi.list).mockResolvedValue(orderTypes);
  vi.mocked(poolsApi.list).mockResolvedValue([
    { id: 1, code: "HJ_CUSTODY", name: "托管池", status: "ACTIVE" },
  ] as never);
  vi.mocked(gameTypesApi.list).mockResolvedValue([] as never);
  vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList() as never);
  vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet() as never);
  vi.mocked(listColumnsApi.all).mockResolvedValue([] as never);
  vi.mocked(sequencesApi.list).mockResolvedValue([] as never);
  vi.mocked(client.api).get.mockResolvedValue({ data: [] });
});

describe("ConfigCenterPanel", () => {
  it("管理员仅替换选中时段的图片，取消不上传，恢复原图保留时段和文案", async () => {
    const schedule = {
      predawn: { start: "00:00", greeting: "凌晨好" }, morning: { start: "06:32", greeting: "早安" },
      noon: { start: "11:00", greeting: "中午好" }, afternoon: { start: "13:00", greeting: "下午好" },
      evening: { start: "18:00", greeting: "晚上好" },
    };
    const replaced = { ...schedule, morning: { ...schedule.morning, image: "a".repeat(64) } };
    vi.mocked(client.api).get.mockResolvedValue({ data: { schedule } });
    vi.mocked(client.api).put.mockResolvedValueOnce({ data: { schedule: replaced } })
      .mockResolvedValueOnce({ data: { schedule } });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "欢迎语与背景" }));
    fireEvent.click(await screen.findByRole("button", { name: "预览上午" }));
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const file = new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], "morning.png", { type: "image/png" });
    const pick = () => fireEvent.change(screen.getByLabelText("替换上午背景"), { target: { files: [file] } });
    const save = screen.getByRole("button", { name: "保存设置" });
    pick();
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(save).toBeDisabled();
    expect(client.api.put).not.toHaveBeenCalled();
    pick();
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(client.api.put).toHaveBeenCalledWith("/workbench/day-schedule", {
      expected_schedule: schedule, schedule, images: { morning: png },
    }));
    const reset = screen.getByRole("button", { name: "恢复原图" });
    await waitFor(() => expect(reset).toBeEnabled());
    fireEvent.click(reset);
    fireEvent.click(save);
    await waitFor(() => expect(client.api.put).toHaveBeenLastCalledWith("/workbench/day-schedule", {
      expected_schedule: replaced, schedule: replaced, images: { morning: null },
    }));
    expect(screen.getByLabelText("上午开始时间")).toHaveValue("06:32");
    expect(screen.getByLabelText("上午欢迎语")).toHaveValue("早安");
  });

  it("管理员为所有账号保存欢迎语和背景时间，冲突和空白输入不可保存", async () => {
    const original = {
      predawn: { start: "00:25", greeting: "凌晨好" }, morning: { start: "06:00", greeting: "上午好" },
      noon: { start: "11:00", greeting: "中午好" }, afternoon: { start: "13:00", greeting: "下午好" },
      evening: { start: "18:00", greeting: "晚上好" },
    };
    const updated = { ...original, morning: { start: "06:32", greeting: "早安" } };
    vi.mocked(client.api).get.mockResolvedValue({ data: { schedule: original } });
    vi.mocked(client.api).put.mockResolvedValue({ data: { schedule: updated } });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "欢迎语与背景" }));
    const first = await screen.findByLabelText("凌晨开始时间");
    expect(first).toHaveValue("00:25");
    fireEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    expect(first).toHaveValue("00:00");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(first).toHaveValue("00:25");
    const start = screen.getByLabelText("上午开始时间");
    const greeting = screen.getByLabelText("上午欢迎语");
    const save = screen.getByRole("button", { name: "保存设置" });
    for (const value of ["00:25", "00:05", ""]) {
      fireEvent.change(start, { target: { value } });
      expect(save).toBeDisabled();
    }
    fireEvent.change(start, { target: { value: "06:32" } });
    fireEvent.change(greeting, { target: { value: "   " } });
    expect(save).toBeDisabled();
    fireEvent.change(greeting, { target: { value: "早安" } });
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(client.api.put).toHaveBeenCalledTimes(1));
    expect(client.api.put).toHaveBeenCalledWith("/workbench/day-schedule", {
      schedule: updated, expected_schedule: original,
    });
    await waitFor(() => expect(save).toBeDisabled());
    expect(greeting).toHaveValue("早安");
  });

  it("失效配置回退到有权访问的首项，无可用配置时不挂载", () => {
    const item = { key: "list-columns", label: "列表字段", group: "FIELD" as const, entityTypes: [], summary: "列表" };
    expect(selectedConfigItem([{ code: "FIELD", label: "字段配置", items: [item] }], "form-fields")).toBe(item);
    expect(selectedConfigItem([], "order-types")).toBeUndefined();
  });

  it("切回配置中心恢复提醒面板，跨分类保留草稿且离开可继续编辑", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const wrapper = (visible: boolean) => <><button data-nav-key="orders">离开配置</button><ConfigCenterPanel visible={visible} /></>;
    const view = renderLight(wrapper(true), { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-interface-copy"));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.type(screen.getByLabelText("消息标题"), "保留");
    await ui.click(screen.getByTestId("center-nav-order-types"));
    await ui.click(screen.getByText("离开配置"));
    await ui.click(await screen.findByText("继续编辑"));
    await ui.click(screen.getByTestId("center-nav-interface-copy"));
    expect(screen.getByLabelText("消息标题")).toHaveValue("保留");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    view.rerender(wrapper(false));
    view.rerender(wrapper(true));
    expect(await screen.findByLabelText("消息标题")).toBeVisible();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });

  it("八类偏好独立导航，切换提醒分组保留草稿，模板不执行业务操作", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    const nav = within(screen.getByRole("navigation", { name: "配置中心导航" }));
    const select = async (name: string) => {
      const button = nav.getByRole("button", { name });
      await ui.click(button);
      await act(async () => { await vi.dynamicImportSettled(); });
      expect(button).toHaveAttribute("aria-pressed", "true");
    };
    for (const label of ["消息通知", "库存预警", "首页工作台", "导入模板", "导出模板", "自动化规则", "界面文案", "操作日志"]) {
      expect(nav.getByRole("button", { name: label })).toBeVisible();
    }
    await select("界面文案");
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.type(screen.getByLabelText("消息标题"), "待办");
    await select("库存预警");
    expect(screen.getByLabelText("绿色上限天数")).toBeVisible();
    expect(screen.getByLabelText("消息标题")).not.toBeVisible();
    await select("界面文案");
    expect(screen.getByLabelText("消息标题")).toHaveValue("待办");
    expect(optionSetsApi.update).not.toHaveBeenCalled();
    await select("首页工作台");
    expect(await screen.findByRole("button", { name: "首页工作台说明" }, { timeout: 10000 })).toBeVisible();
    await select("导入模板");
    expect(await screen.findByLabelText("业务类型来源列", {}, { timeout: 10000 })).toBeVisible();
    expect(screen.queryByLabelText("业务模式来源列")).not.toBeInTheDocument();
    expect(screen.queryByText("下载导入模板")).toBeNull();
    await select("界面文案");
    expect(screen.getByLabelText("消息标题")).toHaveValue("待办");
    await select("导出模板");
    await ui.click(await screen.findByText("管理导出模板"));
    expect(await screen.findByLabelText("文件名前缀")).toBeVisible();
    expect(screen.queryByText(/导出所选列/)).toBeNull();
  });

  it("停用选项必须确认，取消不提交，确认后才停用", async () => {
    const options = [{ value: "source_01", label: "渠道甲", is_default: true }];
    vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet({ code: "SUPPLIER_SOURCE", options }));
    vi.mocked(optionSetsApi.update).mockResolvedValue(optionSet({ code: "SUPPLIER_SOURCE", options: [{ ...options[0], disabled: true, is_default: false }] }));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "合作方建档" }));
    await ui.click(await screen.findByRole("tab", { name: "供货方来源" }));
    const row = (await screen.findAllByText("渠道甲"))[0].closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "停用" }));
    expect(optionSetsApi.update).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "取消" }));
    expect(optionSetsApi.update).not.toHaveBeenCalled();
    await ui.click(within(row).getByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("SUPPLIER_SOURCE", {
      options: [{ value: "source_01", label: "渠道甲", disabled: true, is_default: false }], expected_options: options,
    }));
  });
  it("表单字段的范围选择器有可访问名称", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.scopes).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-form-fields"));
    expect(await screen.findByRole("combobox", { name: "选择表单" })).toBeInTheDocument();
  });
  it("客户建档字段选项可停用", async () => {
    const options = [{ value: "seller", label: "卖家" }];
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "CUSTOMER" ? [{
      id: 37, order_type_code: "CUSTOMER", field_key: "trade_role", field_type: "MULTI_SELECT",
      label: "交易角色", is_active: true, is_custom: true, locked: false, required: false,
      sort_order: 1, options,
    }] : []);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(orderFormFieldsApi.update).mockResolvedValue(undefined as never);
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "客户建档" }));
    await ui.click(await screen.findByRole("tab", { name: "交易角色" }));
    expect(screen.queryByTestId("center-nav-custom-37")).toBeNull();
    expect(screen.queryByRole("button", { name: "新增字典" })).toBeNull();
    expect(screen.getByRole("button", { name: "新增" })).toBeVisible();
    const row = (await screen.findByText("卖家")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(37, {
      options: [{ ...options[0], disabled: true }], expected_options: options,
    }));
  });

  it("客户建档按现有字段展示五项配置并保存到所选字段", async () => {
    const names = ["常玩品类", "信用评级", "找回记录", "付款一致性", "结算偏好"];
    const options = [{ value: "old", label: "原选项" }];
    const fields = names.map((label, index) => ({
      id: index + 1, label, order_type_code: "CUSTOMER", field_type: index ? "SELECT" : "MULTI_SELECT",
      field_key: `field_${index}`, is_custom: true, is_active: true, options,
      sort_order: index, required: false, locked: false,
    }));
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "CUSTOMER" ? fields : []);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    const ui = userEvent.setup();
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "客户建档" }));
    const sourcePanel = within(await screen.findByRole("tabpanel", { name: "客户来源" }));
    await ui.click(await sourcePanel.findByRole("button", { name: "新增" }));
    await ui.type(await sourcePanel.findByPlaceholderText("请输入名称"), "朋友推荐");
    await ui.click(sourcePanel.getByRole("button", { name: "保存客户来源分类" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("CUSTOMER_SOURCE", "朋友推荐"));
    for (const name of names) expect(await screen.findByRole("tab", { name })).toBeVisible();
    await ui.click(screen.getByRole("tab", { name: "结算偏好" }));
    const panel = within(screen.getByRole("tabpanel", { name: "结算偏好" }));
    await panel.findByText("原选项");
    await ui.click(panel.getByRole("button", { name: "新增" }));
    await ui.type(panel.getByPlaceholderText("请输入名称"), "月结");
    await ui.click(panel.getByRole("button", { name: "保存结算偏好" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(5, {
      options: [...options, { value: "", label: "月结" }], expected_options: options,
    }));
  });

  it.each([
    { code: "COUNTERPARTY_TYPE", group: "合作方建档", title: "合作方类型", renamed: "同行商户",
      options: [{ value: "PEER", label: "同行" }, { value: "SUPPLIER", label: "供货方" }, { value: "PLATFORM", label: "平台" }] },
    { code: "LEAD_TYPE", group: "客户建档", title: "需求类型", renamed: "定向找号",
      options: [{ value: "FIND_ACCOUNT", label: "找号" }, { value: "SELL_ACCOUNT", label: "卖号" }, { value: "SPECIFIC_SEARCH", label: "指定搜索" }] },
  ])("$title 可以修改显示名称，保留原编码和顺序", async ({ code, group, title, renamed, options }) => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet({ code, editable: code === "COUNTERPARTY_TYPE", options }));
    const ui = userEvent.setup();
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    expect(screen.queryByRole("button", { name: title })).toBeNull();
    await ui.click(screen.getByRole("button", { name: group }));
    await ui.click(screen.getByRole("tab", { name: title }));
    const panel = within(screen.getByTestId("center-content"));
    const firstRow = (await panel.findAllByText(options[0].label))[0].closest("tr")!;
    expect(panel.getByRole("button", { name: "新增" })).toBeEnabled();
    await ui.click(within(firstRow).getByText("编辑"));
    const input = panel.getByDisplayValue(options[0].label);
    await ui.clear(input);
    await ui.type(input, renamed);
    await ui.click(panel.getByRole("button", { name: `保存${title}` }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      expected_options: options,
      options: [{ ...options[0], label: renamed }, ...options.slice(1)],
    }));
  });

  it.each([
    { tab: "供货方来源", code: "SUPPLIER_SOURCE", value: "source_01", label: "渠道甲" },
    { tab: "合作方类型", code: "COUNTERPARTY_TYPE", value: "PEER", label: "同行" },
  ])("$tab 可以停用", async ({ tab, code, value, label }) => {
    const options = [{ value, label }];
    vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet({ code, options }));
    vi.mocked(optionSetsApi.update).mockResolvedValue(optionSet({ code, options: [{ ...options[0], disabled: true }] }));
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "合作方建档" }));
    await ui.click(screen.getByRole("tab", { name: tab }));
    const row = (await screen.findAllByText(label))[0].closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      options: [{ value, label, disabled: true }], expected_options: options,
    }));
  });

  it("可在业务分类中维护供货方来源和工作室费用科目", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.addItem).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });

    await ui.click(screen.getByRole("button", { name: "合作方建档" }));
    await ui.click(await screen.findByRole("button", { name: "新增" }));
    const supplierForm = (await screen.findByRole("button", { name: "保存供货方来源分类" })).closest("form")!;
    const supplierInput = within(supplierForm).getByPlaceholderText("请输入名称");
    await ui.type(supplierInput, "供货渠道甲");
    await ui.click(screen.getByRole("button", { name: "保存供货方来源分类" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("SUPPLIER_SOURCE", "供货渠道甲"));

    await ui.click(screen.getByTestId("center-nav-studio-expense-items"));
    expect(await screen.findByRole("tab", { name: "支出" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "收入" })).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: "新增" }));
    const expenseForm = (await screen.findByRole("button", { name: "保存支出科目" })).closest("form")!;
    const expenseInput = within(expenseForm).getByPlaceholderText("请输入名称");
    await ui.type(expenseInput, "办公室用品");
    await ui.click(screen.getByRole("button", { name: "保存支出科目" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("STUDIO_EXPENSE_ITEM", "办公室用品"));
    await ui.click(screen.getByRole("tab", { name: "收入" }));
    await ui.click(await screen.findByRole("button", { name: "新增" }));
    const incomeForm = (await screen.findByRole("button", { name: "保存收入科目" })).closest("form")!;
    await ui.type(within(incomeForm).getByPlaceholderText("请输入名称"), "服务收入");
    await ui.click(screen.getByRole("button", { name: "保存收入科目" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("STUDIO_INCOME_ITEM", "服务收入"));
  });

  it("顶部渲染字段配置、业务分类与编号管理，默认显示业务类型页面", async () => {
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    // 仅展示配置中心纳入的四组标题
    expect(await screen.findByText("字段配置")).toBeInTheDocument();
    expect(screen.getByText("业务分类")).toBeInTheDocument();
    expect(screen.getByText("业务规则")).toBeInTheDocument();
    expect(screen.queryByText("数据治理")).toBeNull();
    expect(screen.queryByText("组织与权限")).toBeNull();
    expect(screen.queryByText("作业与外观")).toBeNull();
    expect(screen.getByText("编号管理")).toBeInTheDocument();
    // 默认选中业务类型（无权限门槛），渲染其现有页面（mock 数据 HS）
    expect(await screen.findByText("回收")).toBeInTheDocument();
    // 三组导航项均存在
    expect(screen.getByTestId("center-nav-form-fields")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-order-types")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-business-reminders")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-intermediary-platforms")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-counterparty-profile")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-sequences")).toBeInTheDocument();
  });

  it("标准版按页签切换中介配置，每次展示一张字典表", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-intermediary-platforms"));
    expect(await screen.findByRole("tab", { name: "经手平台" })).toHaveAttribute("aria-selected", "true");
    await ui.click(screen.getByRole("tab", { name: "包赔类型" }));
    expect(await screen.findByRole("button", { name: "新增" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新增经手平台" })).toBeNull();
  });

  it("资金账户不再提供已下线的用途类型入口", async () => {
    seedOrderFormFields();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-pools"));
    expect(await screen.findByRole("heading", { name: "已配置资金账户" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "账户类型" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "类型" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "新增资金账户" }));
    expect(await screen.findByRole("textbox", { name: "名称" })).toBeEnabled();
    expect(screen.queryByRole("combobox", { name: /类型/ })).toBeNull();
  });

  it("点击编号序列后显示只读编号页面", async () => {
    vi.mocked(sequencesApi.list).mockResolvedValue([
      { sequence_key: "STOCK_NO", prefix: "KU_", padding: 5, current_value: 20, next_number: "KU_00021" },
    ]);
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-sequences"));

    const content = screen.getByTestId("center-content");
    expect(await within(content).findByText("KU_00021")).toBeInTheDocument();
    expect(content.querySelectorAll(".ant-card")).toHaveLength(1);
    expect(within(content).getByRole("heading", { name: "已配置编号序列" })).toBeInTheDocument();
    expect(within(content).queryByRole("heading", { name: "编号序列" })).not.toBeInTheDocument();
  });

  it("点击业务提醒后展示库存阈值和提醒开关", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-business-reminders"));

    const content = screen.getByTestId("center-content");
    expect(content.querySelectorAll(".ant-card")).toHaveLength(1);
    expect(within(content).getByRole("heading", { name: "已配置业务提醒" })).toBeInTheDocument();
    expect(within(content).queryByRole("heading", { name: "业务提醒" })).not.toBeInTheDocument();
    for (const label of ["分润提醒", "库存提醒", "逾期提醒"]) {
      expect(await screen.findByText(label)).toBeInTheDocument();
    }
    for (const label of ["待配置", "已配置", "已修改"]) {
      expect(screen.getByRole("switch", { name: label + "提醒" })).toHaveAttribute("aria-checked", "true");
    }
  });

  it("点击顶部页签切换到对应现有页面（业务类型 → 列表字段）", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await screen.findByText("回收");
    await ui.click(screen.getByTestId("center-nav-list-columns"));
    expect(await screen.findByRole("combobox", { name: "选择列表" })).toBeInTheDocument();
    // 业务类型页面已卸载
    expect(screen.queryByText("回收")).toBeNull();
    // 选中态高亮切到列表字段
    expect(screen.getByTestId("center-nav-list-columns").className).toContain("config-center__item--active");
    expect(screen.getByTestId("center-nav-order-types").className).not.toContain("config-center__item--active");

    for (const [key, title] of [["intermediary-platforms", "中介业务配置"], ["counterparty-profile", "合作方建档"]]) {
      await ui.click(screen.getByTestId(`center-nav-${key}`));
      expect(screen.getByTestId(`center-nav-${key}`)).toHaveClass("config-center__item--active");
      expect(within(screen.getByTestId("center-content")).queryByRole("heading", { name: title })).not.toBeInTheDocument();
    }
  });

  it("viewer 隐藏有权限的字段配置项（表单字段），保留无权限项", async () => {
    renderLight(<ConfigCenterPanel />, { user: "viewer" });
    // 无权限项可见
    expect(await screen.findByTestId("center-nav-order-types")).toBeInTheDocument();
    // 有权限项被隐藏
    expect(screen.queryByTestId("center-nav-form-fields")).toBeNull();
    expect(screen.queryByTestId("center-nav-business-reminders")).toBeNull();
    expect(screen.queryByTestId("center-nav-workbench-schedule")).toBeNull();
    expect(screen.getByText("字段配置")).toBeInTheDocument();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const search = screen.getByLabelText("搜索配置");
    await ui.type(search, "自动化规则");
    expect(screen.getByText("未找到匹配的配置")).toBeVisible();
    expect(screen.queryByTestId("center-nav-automation")).toBeNull();
    await ui.clear(search);
    await ui.type(search, "快捷入口");
    expect(screen.getByTestId("center-nav-workbench-layout")).toBeVisible();
    expect(screen.queryByTestId("center-nav-order-types")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/匹配/);
    expect(screen.getAllByText("快捷入口", { selector: "mark" }).length).toBeGreaterThan(0);
    await ui.click(screen.getByRole("button", { name: "清空配置搜索" }));
    expect(search).toHaveFocus();
    expect(screen.getByTestId("center-nav-order-types")).toBeVisible();
  });
});
