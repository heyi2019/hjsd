import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gameTypesApi, sequencesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { poolsApi } from "@/shared/api/pools.api";
import { optionSet, optionSetList } from "@fixtures/api-responses";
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
import { renderLight } from "@fixtures/render";
import { ConfigCenterPanel } from "@/settings/panels/ConfigCenterPanel";

const orderTypes = [
  { id: 1, code: "HS", name: "回收", is_active: true },
] as unknown as import("@/shared/api/types/orders").OrderType[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(orderTypesApi.list).mockResolvedValue(orderTypes);
  vi.mocked(poolsApi.list).mockResolvedValue([
    { id: 1, code: "HJ_CUSTODY", name: "托管池", pool_type: "OTHER", status: "ACTIVE" },
  ] as never);
  vi.mocked(gameTypesApi.list).mockResolvedValue([] as never);
  vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList() as never);
  vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet() as never);
  vi.mocked(listColumnsApi.all).mockResolvedValue([] as never);
  vi.mocked(sequencesApi.list).mockResolvedValue([] as never);
  vi.mocked(client.api).get.mockResolvedValue({ data: [] });
});

describe("ConfigCenterPanel", () => {
  it("交易角色直接维护字段选项", async () => {
    const field = { field_id: 37, order_type_code: "CUSTOMER", field_key: "trade_role",
      field_label: "交易角色", scope_label: "客户建档", field_type: "MULTI_SELECT", is_active: true };
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "CUSTOMER" ? [{
      id: 37, order_type_code: scope, field_key: field.field_key, field_type: field.field_type,
      label: field.field_label, is_active: true, is_custom: true, locked: false, required: false,
      sort_order: 1, options: [{ value: "seller", label: "卖家" }],
    }] : []);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await userEvent.click(screen.getByRole("button", { name: "客户建档" }));
    await userEvent.click(await screen.findByRole("tab", { name: "交易角色" }));
    expect(await screen.findByText("卖家")).toBeVisible();
    expect(screen.queryByTestId("center-nav-custom-37")).toBeNull();
    expect(screen.queryByRole("button", { name: "新增字典" })).toBeNull();
    expect(screen.getByRole("button", { name: "新增交易角色" })).toBeVisible();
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
    await ui.type(await sourcePanel.findByPlaceholderText("请输入名称"), "朋友推荐");
    await ui.click(sourcePanel.getByRole("button", { name: "新增客户来源主数据" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("CUSTOMER_SOURCE", "朋友推荐"));
    for (const name of names) expect(await screen.findByRole("tab", { name })).toBeVisible();
    await ui.click(screen.getByRole("tab", { name: "结算偏好" }));
    const panel = within(screen.getByRole("tabpanel", { name: "结算偏好" }));
    await panel.findByText("原选项");
    await ui.type(panel.getByPlaceholderText("请输入名称"), "月结");
    await ui.click(panel.getByRole("button", { name: "新增结算偏好" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(5, {
      options: [...options, { value: "", label: "月结" }], expected_options: options,
    }));
  });

  it.each([
    { code: "COUNTERPARTY_TYPE", group: "合作方建档", title: "合作方类型", renamed: "同行商户",
      options: [{ value: "PEER", label: "同行" }, { value: "SUPPLIER", label: "供货方" }, { value: "PLATFORM", label: "平台" }] },
    { code: "LEAD_TYPE", group: "客户建档", title: "需求类型", renamed: "定向找号",
      options: [{ value: "FIND_ACCOUNT", label: "找号" }, { value: "SELL_ACCOUNT", label: "卖号" }, { value: "SPECIFIC_SEARCH", label: "指定搜索" }] },
  ])("$title只允许修改显示名称，保留原编码和顺序", async ({ code, group, title, renamed, options }) => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.get).mockResolvedValue(optionSet({ code, editable: false, options }));
    const ui = userEvent.setup();
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    expect(screen.queryByRole("button", { name: title })).toBeNull();
    await ui.click(screen.getByRole("button", { name: group }));
    await ui.click(screen.getByRole("tab", { name: title }));
    const panel = within(screen.getByTestId("center-content"));
    const firstRow = (await panel.findByText(options[0].label)).closest("tr")!;
    expect(panel.queryByRole("button", { name: `新增${title}` })).toBeNull();
    await ui.click(within(firstRow).getByText("编辑"));
    expect(panel.queryByRole("button", { name: /新增|上移|下移|删除/ })).toBeNull();
    const input = panel.getByDisplayValue(options[0].label);
    await ui.clear(input);
    await ui.type(input, renamed);
    await ui.click(panel.getByRole("button", { name: `保存${title}` }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      expected_options: options,
      options: [{ ...options[0], label: renamed }, ...options.slice(1)],
    }));
  });

  it("可在业务主数据中维护供货方来源和工作室费用科目", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.addItem).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });

    await ui.click(screen.getByRole("button", { name: "合作方建档" }));
    expect(screen.queryByRole("button", { name: "新增客户来源主数据" })).toBeNull();
    const supplierForm = (await screen.findByRole("button", { name: "新增供货方来源主数据" })).closest("form")!;
    const supplierInput = within(supplierForm).getByPlaceholderText("请输入名称");
    await ui.type(supplierInput, "供货渠道甲");
    await ui.click(screen.getByRole("button", { name: "新增供货方来源主数据" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("SUPPLIER_SOURCE", "供货渠道甲"));

    await ui.click(screen.getByTestId("center-nav-studio-expense-items"));
    const expenseForm = (await screen.findByRole("button", { name: "新增工作室支出费用科目" })).closest("form")!;
    const expenseInput = within(expenseForm).getByPlaceholderText("请输入名称");
    await ui.type(expenseInput, "办公室用品");
    await ui.click(screen.getByRole("button", { name: "新增工作室支出费用科目" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("STUDIO_EXPENSE_ITEM", "办公室用品"));
  });

  it("顶部渲染字段配置、业务主数据与编号管理，默认显示业务类型页面", async () => {
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    // 仅展示配置中心纳入的四组标题
    expect(await screen.findByText("字段配置")).toBeInTheDocument();
    expect(screen.getByText("业务主数据")).toBeInTheDocument();
    expect(screen.getByText("业务规则")).toBeInTheDocument();
    expect(screen.queryByText("数据治理")).toBeNull();
    expect(screen.queryByText("组织与权限")).toBeNull();
    expect(screen.queryByText("作业与外观")).toBeNull();
    expect(screen.getByText("编号管理")).toBeInTheDocument();
    // 默认选中业务类型（无权限门槛），渲染其现有页面（mock 数据 HS）
    expect(await screen.findByText("HS")).toBeInTheDocument();
    // 三组导航项均存在
    expect(screen.getByTestId("center-nav-form-fields")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-order-types")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-business-reminders")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-intermediary-platforms")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-counterparty-profile")).toBeInTheDocument();
    expect(screen.getByTestId("center-nav-sequences")).toBeInTheDocument();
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
    expect(within(content).getAllByText("编号序列")).toHaveLength(1);
  });

  it("点击业务提醒后展示库存阈值和提醒开关", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-business-reminders"));

    expect(await screen.findByText("库存订单超过多少天提醒")).toBeInTheDocument();
    expect(screen.getByText("新的分润通知")).toBeInTheDocument();
    expect(screen.getByText("逾期合约提醒")).toBeInTheDocument();
  });

  it("业务提醒面板复用配置中心容器，不嵌套重复卡片标题", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await ui.click(screen.getByTestId("center-nav-business-reminders"));

    const content = screen.getByTestId("center-content");
    expect(content.querySelectorAll(".ant-card")).toHaveLength(1);
    expect(within(content).getAllByText("业务提醒")).toHaveLength(1);
  });

  it("点击顶部页签切换到对应现有页面（业务类型 → 列表字段）", async () => {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<ConfigCenterPanel />, { user: "admin" });
    await screen.findByText("HS");
    await ui.click(screen.getByTestId("center-nav-list-columns"));
    // 业务类型页面已卸载
    expect(screen.queryByText("HS")).toBeNull();
    // 选中态高亮切到列表字段
    expect(screen.getByTestId("center-nav-list-columns").className).toContain("config-center__item--active");
    expect(screen.getByTestId("center-nav-order-types").className).not.toContain("config-center__item--active");

    for (const [key, title] of [["intermediary-platforms", "中介业务配置"], ["counterparty-profile", "合作方建档"]]) {
      await ui.click(screen.getByTestId(`center-nav-${key}`));
      expect(screen.getByTestId(`center-nav-${key}`)).toHaveClass("config-center__item--active");
      expect(within(screen.getByTestId("center-content")).getAllByText(title).length).toBeGreaterThan(0);
    }
  });

  it("viewer 隐藏有权限的字段配置项（表单字段），保留无权限项", async () => {
    renderLight(<ConfigCenterPanel />, { user: "viewer" });
    // 无权限项可见
    expect(await screen.findByTestId("center-nav-order-types")).toBeInTheDocument();
    // 有权限项被隐藏
    expect(screen.queryByTestId("center-nav-form-fields")).toBeNull();
    expect(screen.getByText("字段配置")).toBeInTheDocument();
  });
});
