import { CustomerEditModal } from "@/customers/profiles/CustomerEditModal";
import { CustomerCreateModal } from "@/customers/profiles/CustomerCreateModal";
import { appMessage } from "@/shared/ui/appFeedback";
import { Form } from "antd";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi, customersApi } from "@/shared/api/customers.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { resolveMockOnce } from "@fixtures/mock-api";
import { customerDetail, customerSummary, optionSet, pageResponse } from "@fixtures/api-responses";
import { currentReportPeriod } from "@/shared/lib/reportPeriod";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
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
vi.mock("@/shared/api/stocks.api");
vi.mock("@/customers/leads/CustomerLeadPanel", () => ({ CustomerLeadPanel: () => <div /> }));

const customerRows = vi.fn<(params?: Parameters<typeof customersApi.page>[0]) => Promise<import("@/shared/api/types/customers").Customer[]>>();

const customers = [
  {
    id: 1,
    customer_no: "CUS-0001",
    display_name: "张三",
    phone: "13800008888",
    wechat: "zhangsan",
    qq: "10001",
    status: "ACTIVE",
    created_at: "2026-10-18T09:00:00",
    extra_values: { credit_level: "优质", legacy_note: "早期客户" },
  },
  {
    id: 2,
    customer_no: "CUS-0002",
    display_name: "李四",
    phone: "13900009999",
    wechat: "",
    qq: "",
    status: "DISABLED",
    created_at: "2026-09-30T09:00:00",
    extra_values: {},
  },
];

const counterparties = [
  {
    id: 11,
    counterparty_no: "CP-0001",
    display_name: "同行甲",
    type: "PEER",
    contact_name: "李经理",
    phone: "136****6666",
    wechat: "peer_a",
    qq: "20001",
    status: "ACTIVE",
    created_by: "admin", creator_display_name: "档案登记人",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOptionSets();
  vi.mocked(customerRows).mockResolvedValue(customers);
  vi.mocked(customersApi.options).mockResolvedValue(customers);
  vi.mocked(customersApi.page).mockImplementation(async (params) => {
    const items = await vi.mocked(customerRows)(params);
    return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
  });
  vi.mocked(customersApi.summary).mockResolvedValue(customerSummary({ month_count: 1, today_count: 1 }));
  vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
  vi.mocked(customersApi.detail).mockResolvedValue(customerDetail(customers[0], {
    overview: {
      order_count: 1,
      active_order_count: 1,
      completed_order_count: 0,
      cancelled_order_count: 0,
      last_trade_date: "2026-10-18",
      cumulative_profit: "250.00",
      installment_paid_total: "100.00",
      installment_receivable_total: "1000.00",
      installment_remaining_total: "900.00",
      overdue_period_count: 1,
    },
    business: [{
      order_id: 10,
      order_no: "HS-2026-0010",
      order_type: "HS",
      status: "ACTIVE",
      trade_date: "2026-10-18",
      roles: ["BUYER"],
    }],
    installments: [{
      id: 20,
      inst_no: "HS-2026-0010-INS01",
      order_id: 10,
      order_no: "HS-2026-0010",
      contract_type: "STOCK_SALE",
      status: "PENDING",
      display_status: "OVERDUE",
      principal: "1000.00",
      total_receivable: "1000.00",
      paid_amount: "100.00",
      remaining_amount: "900.00",
      overdue_periods: 1,
      first_due_on: "2026-10-17",
    }],
  }));
});
describe("CustomersPage：客户档案", () => {
  it("离开合作方后普通进入不会弹出旧详情，重新深链仍可打开", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(counterparties[0]);
    const view = renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeVisible();
    view.rerender(<CustomersPage active={false} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.rerender(<CustomersPage />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<CustomersPage focusCounterpartyId={11} />);
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeVisible();
  });
  it("新建合作方时可选择并保存来源", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "REF", label: "朋友介绍" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    await user.type(within(dialog).getByLabelText("名称"), "合作方乙");
    await user.click(within(dialog).getByLabelText("合作方来源"));
    await user.click(await screen.findByText("朋友介绍", { selector: ".ant-select-item-option-content" }));
    await user.click(within(dialog).getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({ source: "REF" })));
  });

  it("合作方来源在详情显示名称并可修改", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "REF", label: "朋友介绍" }, { value: "WEB", label: "网络" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    const row = { ...counterparties[0], source: "REF" };
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([row]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(row);
    vi.mocked(counterpartiesApi.patch).mockResolvedValue(row);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("朋友介绍")).toBeVisible();
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const dialog = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(dialog).getByLabelText("合作方来源").closest(".ant-select")).toHaveTextContent("朋友介绍");
    await user.click(within(dialog).getByLabelText("合作方来源"));
    await user.click(await screen.findByText("网络", { selector: ".ant-select-item-option-content" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(counterpartiesApi.patch).toHaveBeenCalledWith(11, expect.objectContaining({ source: "WEB" })));
  });

  it("编辑时保留已删除的历史来源，且不能重新选择", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "WEB", label: "网络" }] }),
      optionSet({ code: "OPTION_ITEM_ARCHIVE", options: [{ value: "SUPPLIER_SOURCE:OLD", label: "旧来源" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    const row = { ...counterparties[0], source: "OLD" };
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([row]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(row);
    vi.mocked(counterpartiesApi.patch).mockResolvedValue(row);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("旧来源")).toBeVisible();
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const dialog = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(dialog).getByLabelText("合作方来源").closest(".ant-select")).toHaveTextContent("旧来源");
    await user.click(within(dialog).getByLabelText("合作方来源"));
    expect((await screen.findByText("旧来源", { selector: ".ant-select-item-option-content" })).closest(".ant-select-item-option")).toHaveClass("ant-select-item-option-disabled");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(counterpartiesApi.patch).toHaveBeenCalledWith(11, expect.objectContaining({ source: "OLD" })));
  });
  it("合作方末页拉黑后回到仍有数据的页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let changed = false;
    const last = { ...counterparties[0], id: 12, counterparty_no: "CP-LAST" };
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      return pageResponse(offset ? (changed ? [] : [last]) : [counterparties[0]], { total: changed ? 10 : 11, offset, limit: 10 });
    });
    vi.mocked(counterpartiesApi.setStatus).mockImplementation(async () => { changed = true; return last; });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await user.click(screen.getByTitle("2"));
    const row = (await screen.findByText("CP-LAST")).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: /拉\s*黑/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*定|确\s*认/ }));
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 })));
    expect(await screen.findByText("CP-0001")).toBeVisible();
  });

  it("合作方首屏失败后显示不可用并可重试", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockRejectedValueOnce(new Error("合作方读取失败"));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    expect(await screen.findByText(/合作方读取失败/)).toBeVisible();
    expect(screen.getByText("合作方数据不可用，请点击重新加载")).toBeVisible();
    vi.mocked(counterpartiesApi.page).mockResolvedValueOnce(pageResponse(counterparties));
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CP-0001")).toBeInTheDocument();
  });
  it("合作方详情失败时保留列表，并可在详情内重试", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockRejectedValueOnce(new Error("合作方详情读取失败")).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(await screen.findByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByText("CP-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/合作方详情读取失败/)).toBeVisible();
    expect(screen.queryByText("合作方数据不可用，请点击重新加载")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
  });
  it("合作方详情数据缺失时在抽屉提示并可重试", async () => {
    vi.mocked(counterpartiesApi.get).mockResolvedValueOnce(null as never).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("合作方详情数据不完整，请重新加载")).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
  });
  it("深链打开合作方详情失败后仍可在抽屉中重试", async () => {
    vi.mocked(counterpartiesApi.get).mockRejectedValueOnce(new Error("合作方详情读取失败")).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/合作方详情读取失败/)).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
    expect(counterpartiesApi.get).toHaveBeenLastCalledWith(11);
  });
  it("合作方翻页时加载后台下一页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => pageResponse(
      [{ ...counterparties[0], counterparty_no: params?.offset === 10 ? "CP-PAGE2" : "CP-0001" }],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await user.click(screen.getByTitle("2"));
    expect(await screen.findByText("CP-PAGE2")).toBeInTheDocument();
    expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }));
  });

  it("合作方在后续页切换周期时只请求新周期第一页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => pageResponse(
      [{ ...counterparties[0], counterparty_no: params?.offset === 10 ? "CP-PAGE2" : "CP-0001" }],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await user.click(screen.getByTitle("2"));
    await screen.findByText("CP-PAGE2");
    vi.mocked(counterpartiesApi.page).mockClear();
    await user.click(screen.getByRole("button", { name: "上期" }));
    await screen.findByText("CP-0001");
    expect(counterpartiesApi.page).toHaveBeenCalledTimes(1);
    expect(counterpartiesApi.page).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }));
  });
  it("关闭并打开另一合作方后，迟到的详情不能覆盖当前档案", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const second = { ...counterparties[0], id: 12, counterparty_no: "CP-0002", display_name: "同行乙", contact_name: "乙联系人" };
    let finishFirst!: (value: Awaited<ReturnType<typeof counterpartiesApi.get>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof counterpartiesApi.get>>>((resolve) => { finishFirst = resolve; });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([counterparties[0], second]));
    vi.mocked(counterpartiesApi.get).mockImplementation((id) => id === 11 ? first : Promise.resolve(second));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("link", { name: "CP-0002" }));
    expect(await screen.findByText("乙联系人")).toBeInTheDocument();
    await act(async () => { finishFirst(counterparties[0]); await first; });
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("乙联系人")).toBeInTheDocument();
    expect(within(drawer).queryByText("李经理")).not.toBeInTheDocument();
  });

  it("合作方建档使用配置的默认类型", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "COUNTERPARTY_TYPE", editable: false, options: [{ value: "PEER", label: "同行" }, { value: "PLATFORM", label: "平台", is_default: true }],
    })] });
    act(() => notifyReferenceDataChanged("optionSets"));
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    await user.type(within(dialog).getByLabelText("名称"), "测试平台");
    await user.click(within(dialog).getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({ type: "PLATFORM" })));
  });

  it("打开合作方建档不重复加载字段配置", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "COUNTERPARTY_TYPE", editable: false, options: [{ value: "PEER", label: "同行商户" }],
    })] });
    act(() => notifyReferenceDataChanged("optionSets"));
    await user.click(within(dialog).getByRole("combobox", { name: "类型" }));
    expect(await screen.findByText("同行商户", { selector: ".ant-select-item-option-content" })).toBeVisible();
    await screen.findByLabelText("名称");
    expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1);
  });

  it("打开合作方编辑不重复加载字段配置", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1));
    await user.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑合作方 · CP-0001");
    expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1);
  });

  it("合作方字段配置失败后必须重新加载，不能丢弃已填写的扩展字段", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let calls = 0;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => {
      if (scope !== "COUNTERPARTY") return [];
      calls += 1;
      if (calls === 1) throw new Error("字段配置暂不可用");
      return [{ id: 202, order_type_code: scope, field_key: "new_custom_field", label: "合作方新字段", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true }] as never;
    });
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(calls).toBe(1));
    await user.click(screen.getByRole("button", { name: /新建合作方$/ }));
    expect(await screen.findByText(/字段配置暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "建档" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "建档" })).toBeEnabled());
    await user.type(screen.getByLabelText("名称"), "新合作方");
    await user.type(await screen.findByLabelText("合作方新字段"), "保留字段值");
    await user.click(screen.getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      extra_values: { new_custom_field: "保留字段值" },
    })));
  });

  it("合作方详情按配置显示扩展选项名称并保留未知值", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "COUNTERPARTY" ? [{
      id: 202, order_type_code: scope, field_key: "category", label: "分类", field_type: "MULTI_SELECT",
      options: [{ value: "option_1", label: "平台服务" }], required: false, is_active: true,
      sort_order: 1, locked: false, is_custom: true,
    }] as never : []);
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], extra_values: { category: ["option_1", "old_option"] } });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("button", { name: /详情/ }));
    expect(await within(await screen.findByRole("dialog")).findByText("平台服务、old_option")).toBeInTheDocument();
  });

  it("合作方详情字段配置失败时可重试，不误报历史字段已删除", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let failed = true;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => {
      if (scope !== "COUNTERPARTY") return [];
      if (failed) throw new Error("配置暂不可用");
      return [{ id: 202, order_type_code: scope, field_key: "category", label: "分类", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true }] as never;
    });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], extra_values: { category: "平台服务" } });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByText("CP-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(within(drawer).queryByText(/已删除|未配置扩展字段/)).not.toBeInTheDocument();
    failed = false;
    await user.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("平台服务")).toBeInTheDocument();
  });

  it("合作方详情编辑使用最新资料而非旧列表行", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], display_name: "最新合作方名称" });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("button", { name: /详情/ }));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText("最新合作方名称");
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const modal = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(modal).getByLabelText("名称")).toHaveValue("最新合作方名称");
  });

});
