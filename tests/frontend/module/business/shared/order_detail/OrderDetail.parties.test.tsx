import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";
import { groupOperationEvents, OrderDetail } from "@/business/shared/order_detail/OrderDetail";
import { buildOperationPlatformUsage, buildUnlistingOptions, createOperationPlatformOptions, OrderDetailOperationSection, resolveOperationEventContent } from "@/business/shared/order_detail/OrderDetailOperationSection";
import { OrderDetailExecutionSection } from "@/business/shared/order_detail/OrderDetailExecutionSection";
import { OrderDetailMoneyInput } from "@/business/shared/order_detail/OrderDetailMoneyInput";
import { findCurrentSaleEvent } from "@/business/shared/order_detail/OrderDetailDeliverySection";
import { buildCustomerOptions, getPartySelectionDelta, groupCustomerIdsByRole, mergePartySearch } from "@/business/shared/order_detail/party-selection";
import type { OrderDetailMeta } from "@/business/shared/order_detail/OrderDetail.shared";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { customersApi, counterpartiesApi } from "@/shared/api/customers.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { optionSetList } from "@fixtures/api-responses";
import { renderApp, renderLight } from "@fixtures/render";

const account = {
  id: 1,
  game_account: "acc-1",
  inventory_type: "RECOVERY",
  status: "WAITING",
  created_by: "admin",
  created_at: "2026-10-01T09:30:00",
  account_description: "高段位账号",
  account_images: [],
  has_secondary: false,
  cost_amount: "100.00",
} as unknown as Account;

const emptyMeta: OrderDetailMeta = {
  listedPlatform: "-", listedAt: "-", listedOperator: "-",
  unlistedPlatform: "-", unlistedAt: "-", unlistedOperator: "-",
  descriptionAt: "-", descriptionOperator: "-", imagesAt: "-", imagesOperator: "-",
  accountDescription: "-", orderParties: null, orderExtras: [],
};

afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
  });
  vi.restoreAllMocks();
});

beforeEach(() => {
  // OrderDetail 编辑态会按 scope 异步加载字段配置。测试不关心配置接口本身，
  // 固定为空响应并主动等待一次微任务，避免异步清理状态落在测试 act 之外。
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue([]);
  vi.spyOn(orderFormFieldsApi, "list").mockResolvedValue([]);
  vi.spyOn(orderFormFieldsApi, "listSectionLabels").mockResolvedValue({});
  vi.spyOn(optionSetsApi, "list").mockResolvedValue(optionSetList([
    { id: 1, code: "COUNTERPARTY_TYPE", label: "合作方类型", group: "CUSTOMER", editable: true, options: [{ value: "PEER", label: "同行" }] },
  ]));
  vi.spyOn(gameTypesApi, "list").mockResolvedValue([]);
  vi.spyOn(customersApi, "options").mockResolvedValue([]);
  vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
});

async function settleFieldConfig() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function changeAndFlushPartySearch(input: HTMLElement, value: string, clearFirst = false) {
  vi.useFakeTimers();
  try {
    if (clearFirst) fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value } });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  } finally {
    vi.useRealTimers();
  }
}

describe("OrderDetail", () => {
  it.each([["HS", "选择卖家", "新建卖家"], ["TH", "选择合作方", "新建合作方"]])("手机编辑 %s 参与方时向上显示搜索入口", async (orderType, selectName, createName) => {
    const originalMatchMedia = vi.mocked(window.matchMedia).getMockImplementation()!;
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...originalMatchMedia(query), matches: query.includes("max-width: 640px") }));
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: selectName });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "测试名称");
    const create = await screen.findByRole("button", { name: `${createName}：测试名称` });
    expect(create.closest(".ant-select-dropdown")).toHaveClass("ant-select-dropdown-placement-topLeft");
  });

  it.each([["HS", "选择卖家"], ["TH", "选择合作方"]])("%s 参与方换词立即隐藏旧候选，失败后重试原词", async (orderType, label) => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: orderType + "0022", order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    let attempts = 0;
    const lookup = async (keyword?: string) => {
      if (!keyword) return [];
      if (keyword === "新" && ++attempts === 1) throw new Error("参与方搜索失败");
      return [{ id: 8, customer_no: "C8", counterparty_no: "CP8", display_name: keyword + "候选" }];
    };
    vi.mocked(customersApi.options).mockImplementation(lookup);
    vi.mocked(counterpartiesApi.options).mockImplementation((_type, keyword) => lookup(keyword));
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const input = await screen.findByRole("combobox", { name: label });
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.click(input);
    await changeAndFlushPartySearch(input, "旧");
    expect(await screen.findByRole("option", { name: /旧候选/ })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "新" } });
    expect(screen.queryByRole("option", { name: /旧候选/ })).toBeNull();
    const alert = (await screen.findByText("参与方搜索失败")).closest('[role="alert"]') as HTMLElement;
    await userEvent.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText("参与方搜索失败")).toBeNull());
    await waitFor(() => expect(attempts).toBe(2));
    await userEvent.click(input);
    expect(input).toHaveValue("新");
    expect(await screen.findByRole("option", { name: /新候选/ })).toBeInTheDocument();
  });

  it("未显式传订单 ID 时使用库存来源订单编辑参与方", async () => {
    const sourceAccount = { ...account, source_order_id: 22, source_order_no: "HS0022" } as Account;
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={sourceAccount} detail={detail} loading={false} editing={sourceAccount} employees={[]} />);
    expect(await screen.findByRole("combobox", { name: "选择卖家" })).toBeInTheDocument();
  });

  it("订单参与方按关键词向后端搜索客户", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => keyword === "远端客户" ? [{ id: 33, customer_no: "C033", display_name: "远端客户" }] : []);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await userEvent.type(select, "远端客户");
    expect(await screen.findByRole("option", { name: /远端客户/ })).toBeInTheDocument();
  });

  it("新建参与方前精确查找已有客户并复用", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.mocked(customersApi.options).mockImplementation(async (name, exact) => exact && name === "已有卖家" ? [{ id: 9, customer_no: "C009", display_name: "已有卖家" }] : []);
    const create = vi.spyOn(customersApi, "create");
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "已有卖家");
    await userEvent.click(screen.getByRole("button", { name: /新建卖家/ }));
    await waitFor(() => expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "customer", entity_id: 9, role: "SELLER", display_name: "已有卖家" }));
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ["买家", "customer", "BUYER", "C002"],
    ["合作方", "counterparty", "PEER", "CP002"],
  ])("%s 同名时按档案编号选择后才关联", async (label, kind, role, number) => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH",
      customers: [{ id: 7, display_name: "原买家", role: "BUYER" }],
      counterparties: [{ id: 8, display_name: "原合作方", role: "PEER" }], events: [] }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.mocked(customersApi.options).mockImplementation(async (_name, exact) => exact ? [
      { id: 1, customer_no: "C001", display_name: "同名甲" }, { id: 2, customer_no: "C002", display_name: "同名甲" },
    ] : []);
    vi.mocked(counterpartiesApi.options).mockImplementation(async (_type, _name, exact) => exact ? [
      { id: 1, counterparty_no: "CP001", display_name: "同名甲" }, { id: 2, counterparty_no: "CP002", display_name: "同名甲" },
    ] : []);
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: `选择${label}` });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "同名甲");
    await userEvent.click(screen.getByRole("button", { name: `新建${label}：同名甲` }));
    expect(onPartyEdit).not.toHaveBeenCalled();
    expect(screen.getByText(`原${label}`, { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: `原${label}` })).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole("option", { name: new RegExp(number) }));
    expect(onPartyEdit).toHaveBeenCalledTimes(1);
    expect(onPartyEdit).toHaveBeenCalledWith(22, expect.objectContaining({ entity_type: kind, entity_id: 2, role }));
  });

  it.each([
    { kind: "客户", select: "选择买家", button: "新建买家", fail: "客户创建失败" },
    { kind: "合作方", select: "选择合作方", button: "新建合作方", fail: "合作方创建失败" },
  ])("$kind 创建失败在参与方区域显示并允许重试", async ({ kind, select, button, fail }) => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const create = kind === "客户"
      ? vi.spyOn(customersApi, "create").mockRejectedValueOnce(new Error(fail))
      : vi.spyOn(counterpartiesApi, "create").mockRejectedValueOnce(new Error(fail));
    create.mockResolvedValueOnce((kind === "客户"
      ? { customer: { id: 91, customer_no: "C091", display_name: "新参与方" } }
      : { id: 92, counterparty_no: "CP092", display_name: "新参与方", type: "PEER", status: "ACTIVE" }) as never);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const input = await screen.findByRole("combobox", { name: select });
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.type(input, "新参与方");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(button) }));
    const error = await screen.findByText(fail);
    expect(error.closest('[role="alert"]')).toBeInTheDocument();
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("combobox", { name: select })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: new RegExp(button) }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(fail)).not.toBeInTheDocument());
  });

  it("其他入口更新参与方草稿时保留当前正在输入的客户搜索词", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={{}} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.type(seller, "搜索中");
    const partyDrafts = { 22: [{ entity_type: "customer" as const, entity_id: 2, role: "BUYER", display_name: "客户乙" }] };
    rerender(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} />);
    expect(seller).toHaveValue("搜索中");
  });

  it("本地修改后仍同步同一订单来自其他入口的参与方草稿", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([{ id: 1, customer_no: "C001", display_name: "客户甲" }, { id: 2, customer_no: "C002", display_name: "客户乙" }]);
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={{}} onPartyEdit={vi.fn()} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.click(seller);
    await userEvent.click(await screen.findByRole("option", { name: /客户甲/ }));
    const partyDrafts = { 22: [{ entity_type: "customer" as const, entity_id: 1, role: "SELLER" }, { entity_type: "customer" as const, entity_id: 2, role: "BUYER" }] };
    rerender(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} onPartyEdit={vi.fn()} />);
    expect(await screen.findByText("C002 · 客户乙", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
    expect(screen.getByText("C001 · 客户甲", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
  });

  it("重新挂载订单详情时从待保存草稿恢复参与方选择", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [{ id: 1, display_name: "原卖家", role: "SELLER" }], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([]);
    const partyDrafts = { 22: [{ entity_type: "customer" as const, entity_id: 1, role: "SELLER", operation: "remove" as const }, { entity_type: "customer" as const, entity_id: 3, role: "SELLER", display_name: "新客户" }] };
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} />);
    expect(await screen.findByText("新客户", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
    expect(screen.queryByText("原卖家", { selector: ".ant-select-selection-item-content" })).not.toBeInTheDocument();
  });

  it("移除合作方时同时撤销该合作方的草稿角色", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [{ id: 7, display_name: "合作方甲", role: "PEER" }], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const partyDrafts = { 22: [{ entity_type: "counterparty" as const, entity_id: 7, role: "PLATFORM", display_name: "合作方甲" }] };
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} onPartyEdit={onPartyEdit} />);
    const label = await screen.findByText("合作方甲", { selector: ".ant-select-selection-item-content" });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择合作方" })).toBeEnabled());
    const tag = label.closest(".ant-select-selection-item") as HTMLElement;
    await userEvent.click(within(tag).getByLabelText("close"));
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "counterparty", entity_id: 7, role: "PEER", operation: "remove" });
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "counterparty", entity_id: 7, role: "PLATFORM", operation: "remove" });
  });

  it("恢复草稿时保留仍有其他角色的合作方", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [{ id: 7, display_name: "合作方甲", role: "PEER" }, { id: 7, display_name: "合作方甲", role: "PLATFORM" }], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const partyDrafts = { 22: [{ entity_type: "counterparty" as const, entity_id: 7, role: "PEER", operation: "remove" as const }] };
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} />);
    expect(await screen.findByText("合作方甲", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
  });

  it("订单详情刷新时保留尚未保存的参与方选择", async () => {
    const detail = () => ({ orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } }) as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([{ id: 3, customer_no: "C003", display_name: "新客户" }]);
    const onPartyEdit = vi.fn();
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail()} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.click(select);
    await userEvent.click(await screen.findByRole("option", { name: /新客户/ }));
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "customer", entity_id: 3, role: "SELLER", display_name: "C003 · 新客户" });
    const partyDrafts = { 22: [{ entity_type: "customer" as const, entity_id: 3, role: "SELLER", display_name: "C003 · 新客户" }] };
    await act(async () => { rerender(<OrderDetail row={account} detail={detail()} contextOrderId={22} loading={false} editing={account} employees={[]} partyDrafts={partyDrafts} onPartyEdit={onPartyEdit} />); });
    expect(screen.getByText("C003 · 新客户", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
  });

  it("编辑参与方时保留已有客户角色，并按原角色移除买家", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [{ id: 1, display_name: "卖家", role: "SELLER" }, { id: 2, display_name: "买家", role: "BUYER" }], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([{ id: 1, customer_no: "C001", display_name: "卖家" }, { id: 2, customer_no: "C002", display_name: "买家" }, { id: 3, customer_no: "C003", display_name: "新客户" }]);
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(select).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "选择买家" })).toBeInTheDocument();
    await userEvent.click(select);
    await userEvent.click(await screen.findByRole("option", { name: /新客户/ }));
    expect(onPartyEdit).toHaveBeenCalledTimes(1);
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "customer", entity_id: 3, role: "SELLER", display_name: "C003 · 新客户" });
    onPartyEdit.mockClear();
    const buyerTag = screen.getAllByTitle("C002 · 买家").find((item) => item.closest(".ant-select-selection-item"))!.closest(".ant-select-selection-item")!;
    await userEvent.click(within(buyerTag as HTMLElement).getByLabelText("close"));
    expect(onPartyEdit).toHaveBeenCalledTimes(1);
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "customer", entity_id: 2, role: "BUYER", operation: "remove" });
  });

  it.each([
    ["HS", ["选择卖家", "选择买家"], false],
    ["TH", ["选择买家"], true],
    ["DG", ["选择委托方"], true],
  ])("%s 订单按业务类型显示参与方角色", async (orderType, customerLabels, hasPartner) => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TEST0022", order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([]);
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    for (const label of customerLabels) expect(await screen.findByRole("combobox", { name: label })).toBeInTheDocument();
    expect(Boolean(screen.queryByRole("combobox", { name: "选择合作方" }))).toBe(hasPartner);
  });

  it.each([ ["HS", "选择卖家", "新建卖家"], ["TH", "选择合作方", "新建合作方"] ])("%s 新建参与方请求期间快速重复点击只创建一次", async (orderType, selectName, buttonName) => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TEST0022", order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([]);
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    const create = orderType === "HS" ? vi.spyOn(customersApi, "create").mockReturnValue(pending) : vi.spyOn(counterpartiesApi, "create").mockReturnValue(pending);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: selectName });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "新参与方");
    const button = screen.getByRole("button", { name: new RegExp(buttonName) });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await act(async () => { finish((orderType === "HS" ? { customer: { id: 10, customer_no: "C010", display_name: "新参与方", status: "ACTIVE" }, duplicate_candidates: [] } : { id: 10, counterparty_no: "CP010", display_name: "新参与方", type: "PEER", status: "ACTIVE" }) as never); await pending; });
  });

  it.each([ ["HS", "选择卖家", "新建卖家"], ["TH", "选择合作方", "新建合作方"] ])("%s 新建参与方完成时，不写入后来切换的订单", async (orderType, selectName, buttonName) => {
    const detail = (id: number) => ({ orders: [{ active_consignments: [], order_id: id, order_no: `TEST${id}`, order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } }) as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([]);
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    const create = orderType === "HS" ? vi.spyOn(customersApi, "create").mockReturnValue(pending) : vi.spyOn(counterpartiesApi, "create").mockReturnValue(pending);
    const onPartyEdit = vi.fn();
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail(22)} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: selectName });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "新参与方");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(buttonName) }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    rerender(<OrderDetail row={account} detail={detail(23)} contextOrderId={23} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    await act(async () => finish((orderType === "HS" ? { customer: { id: 10, customer_no: "C010", display_name: "新参与方", status: "ACTIVE" }, duplicate_candidates: [] } : { id: 10, counterparty_no: "CP010", display_name: "新参与方", type: "PEER", status: "ACTIVE" }) as never));
    expect(onPartyEdit).not.toHaveBeenCalled();
  });

  it.each([ ["HS", "选择卖家", "新建卖家"], ["TH", "选择合作方", "新建合作方"] ])("%s 切换订单后旧参与方创建不阻塞新订单", async (orderType, selectName, buttonName) => {
    const detail = (id: number) => ({ orders: [{ active_consignments: [], order_id: id, order_no: `TEST${id}`, order_type: orderType, customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } }) as unknown as AccountExecutionDetail;
    let finishOld!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finishOld = resolve; });
    const created = orderType === "HS" ? { customer: { id: 11, customer_no: "C011", display_name: "新订单客户" } } : { id: 11, counterparty_no: "CP011", display_name: "新订单客户", type: "PEER", status: "ACTIVE" };
    const create = orderType === "HS" ? vi.spyOn(customersApi, "create") : vi.spyOn(counterpartiesApi, "create");
    create.mockReturnValueOnce(pending).mockResolvedValueOnce(created as never);
    const onPartyEdit = vi.fn();
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail(22)} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    let select = await screen.findByRole("combobox", { name: selectName });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "旧订单客户");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(buttonName) }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    rerender(<OrderDetail row={account} detail={detail(23)} contextOrderId={23} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    select = await screen.findByRole("combobox", { name: selectName });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "新订单客户");
    await userEvent.click(screen.getByRole("button", { name: new RegExp(buttonName) }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(onPartyEdit).toHaveBeenCalledWith(23, expect.objectContaining({ entity_id: 11 }));
    await act(async () => finishOld((orderType === "HS" ? { customer: { id: 10, customer_no: "C010", display_name: "旧订单客户" } } : { id: 10, counterparty_no: "CP010", display_name: "旧订单客户", type: "PEER", status: "ACTIVE" }) as never));
  });

  it("切换订单后，旧订单的客户搜索结果不能覆盖新订单候选", async () => {
    const detail = (id: number) => ({ orders: [{ active_consignments: [], order_id: id, order_no: `HS${id}`, order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } }) as unknown as AccountExecutionDetail;
    let finishOld!: (rows: Awaited<ReturnType<typeof customersApi.options>>) => void;
    const old = new Promise<Awaited<ReturnType<typeof customersApi.options>>>((resolve) => { finishOld = resolve; });
    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => keyword === "旧" ? old : [{ id: 2, customer_no: "C002", display_name: "新订单候选" }]);
    const { rerender } = renderApp(<OrderDetail row={account} detail={detail(22)} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.click(seller);
    await changeAndFlushPartySearch(seller, "旧");
    await waitFor(() => expect(customersApi.options).toHaveBeenCalledWith("旧"));
    rerender(<OrderDetail row={account} detail={detail(23)} contextOrderId={23} loading={false} editing={account} employees={[]} />);
    await act(async () => { finishOld([{ id: 1, customer_no: "C001", display_name: "旧订单候选" }]); await old; });
    await userEvent.click(screen.getByRole("combobox", { name: "选择卖家" }));
    expect(screen.queryByRole("option", { name: /旧订单候选/ })).not.toBeInTheDocument();
    expect(await screen.findByRole("option", { name: /新订单候选/ })).toBeInTheDocument();
  });

  it("切换客户角色时恢复该角色的搜索结果", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.mocked(customersApi.options).mockImplementation(async (keyword) => keyword === "甲"
      ? [{ id: 1, customer_no: "C001", display_name: "客户甲" }]
      : keyword === "乙" ? [{ id: 2, customer_no: "C002", display_name: "客户乙" }] : []);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.click(seller);
    await changeAndFlushPartySearch(seller, "甲");
    expect(await screen.findByRole("option", { name: /客户甲/ })).toBeInTheDocument();
    const buyer = screen.getByRole("combobox", { name: "选择买家" });
    await userEvent.click(buyer);
    await changeAndFlushPartySearch(buyer, "乙");
    expect(await screen.findByRole("option", { name: /客户乙/ })).toBeInTheDocument();
    await userEvent.click(seller);
    expect(await screen.findByRole("option", { name: /客户甲/ })).toBeInTheDocument();
  });

  it("选择客户后恢复默认候选供其他角色选择", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.mocked(customersApi.options).mockImplementation(async (keyword) => keyword
      ? [{ id: 2, customer_no: "C002", display_name: "搜索客户" }]
      : [{ id: 1, customer_no: "C001", display_name: "默认客户" }]);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.click(seller);
    await changeAndFlushPartySearch(seller, "搜索");
    await userEvent.click(await screen.findByRole("option", { name: /搜索客户/ }));
    await userEvent.click(screen.getByRole("combobox", { name: "选择买家" }));
    expect(await screen.findByRole("option", { name: /默认客户/ })).toBeInTheDocument();
  });

  it("客户搜索返回时保留请求期间在另一角色新选的客户", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    let finishSearch!: (rows: Awaited<ReturnType<typeof customersApi.options>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof customersApi.options>>>((resolve) => { finishSearch = resolve; });
    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => keyword === "查询" ? pending : [{ id: 1, customer_no: "C001", display_name: "待选客户" }]);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const seller = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(seller).toBeEnabled());
    await userEvent.click(seller);
    await changeAndFlushPartySearch(seller, "查询");
    await waitFor(() => expect(customersApi.options).toHaveBeenCalledWith("查询"));
    await userEvent.click(screen.getByRole("combobox", { name: "选择买家" }));
    const options = await screen.findAllByRole("option", { name: /待选客户/ });
    await userEvent.click(options[options.length - 1]);
    await act(async () => { finishSearch([]); await pending; });
    await userEvent.click(seller);
    expect(screen.getAllByRole("option", { name: /待选客户/ }).length).toBeGreaterThan(0);
  });

  it("参与方多选支持输入新名字并在下拉中新建", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([]);
    const create = vi.spyOn(customersApi, "create").mockResolvedValue({ customer: { id: 10, customer_no: "C010", display_name: "新卖家", status: "ACTIVE" }, duplicate_candidates: [] } as never);
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.type(select, "新卖家");
    await userEvent.click(screen.getByRole("button", { name: /新建卖家/ }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ display_name: "新卖家" }));
    expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "customer", entity_id: 10, role: "SELLER", display_name: "新卖家" });
  });

  it("客户名单加载失败时保留渠道方选择，并可重试客户加载", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockRejectedValueOnce(new Error("客户名单读取失败")).mockResolvedValue([{ id: 1, customer_no: "C001", display_name: "已有客户" }]);
    vi.spyOn(customersApi, "create");
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([{ id: 2, counterparty_no: "CP002", display_name: "渠道甲", type: "PEER", status: "ACTIVE" }] as never);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    expect(await screen.findByText(/客户名单读取失败/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "选择买家" })).toBeDisabled();
    await userEvent.click(screen.getByRole("combobox", { name: "选择合作方" }));
    expect(await screen.findByRole("option", { name: /渠道甲/ })).toBeInTheDocument();
    const alert = screen.getByText(/客户名单读取失败/).closest('[role="alert"]') as HTMLElement;
    await userEvent.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择买家" })).toBeEnabled());
    await userEvent.click(screen.getByRole("combobox", { name: "选择买家" }));
    expect(await screen.findByRole("option", { name: /已有客户/ })).toBeInTheDocument();
    expect(customersApi.create).not.toHaveBeenCalled();
  });

  it("渠道方名单加载失败时保留客户选择，并可重试渠道方加载", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockResolvedValue([{ id: 1, customer_no: "C001", display_name: "已有客户" }]);
    vi.spyOn(counterpartiesApi, "options").mockRejectedValueOnce(new Error("渠道名单读取失败")).mockResolvedValue([{ id: 2, counterparty_no: "CP002", display_name: "渠道甲", type: "PEER", status: "ACTIVE" }] as never);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    expect(await screen.findByText(/渠道名单读取失败/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "选择合作方" })).toBeDisabled();
    await userEvent.click(screen.getByRole("combobox", { name: "选择买家" }));
    expect(await screen.findByRole("option", { name: /已有客户/ })).toBeInTheDocument();
    const alert = screen.getByText(/渠道名单读取失败/).closest('[role="alert"]') as HTMLElement;
    await userEvent.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "选择合作方" })).toBeEnabled());
    await userEvent.click(screen.getByRole("combobox", { name: "选择合作方" }));
    expect(await screen.findByRole("option", { name: /渠道甲/ })).toBeInTheDocument();
  });

  it("合作方搜索保留历史已选项，新建前精确查找首批以外的同名记录", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [{ id: 7, display_name: "历史合作方", role: "PEER" }], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    const options = vi.spyOn(counterpartiesApi, "options").mockImplementation(async (_type, _keyword, exact) => exact ? [{ id: 99, counterparty_no: "CP099", display_name: "末尾同行" }] : []);
    const create = vi.spyOn(counterpartiesApi, "create").mockResolvedValue({ id: 100, counterparty_no: "CP100", display_name: "末尾同行", type: "PEER", status: "ACTIVE" });
    const onPartyEdit = vi.fn();
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} onPartyEdit={onPartyEdit} />);
    const select = await screen.findByRole("combobox", { name: "选择合作方" });
    await waitFor(() => expect(select).toBeEnabled());
    expect(screen.getByText("历史合作方", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
    await userEvent.type(select, "末尾同行");
    await userEvent.click(screen.getByRole("button", { name: /新建合作方/ }));
    await waitFor(() => expect(onPartyEdit).toHaveBeenCalledWith(22, { entity_type: "counterparty", entity_id: 99, role: "PEER", display_name: "末尾同行" }));
    expect(options).toHaveBeenCalledWith(undefined, "末尾同行", true);
    expect(create).not.toHaveBeenCalled();
    expect(screen.getByText("历史合作方", { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
  });

  it("合作方搜索较早的响应不能覆盖较新的关键词", async () => {
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "TH0022", order_type: "TH", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    let resolveOld!: (value: Awaited<ReturnType<typeof counterpartiesApi.options>>) => void;
    const old = new Promise<Awaited<ReturnType<typeof counterpartiesApi.options>>>((resolve) => { resolveOld = resolve; });
    vi.spyOn(counterpartiesApi, "options").mockImplementation(async (_type, keyword) => keyword === "旧" ? old : keyword === "新" ? [{ id: 2, counterparty_no: "CP2", display_name: "新渠道" }] : []);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: "选择合作方" });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.click(select);
    await changeAndFlushPartySearch(select, "旧");
    await waitFor(() => expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, "旧"));
    await changeAndFlushPartySearch(select, "新", true);
    expect(await screen.findByRole("option", { name: /新渠道/ })).toBeInTheDocument();
    await act(async () => { resolveOld([{ id: 1, counterparty_no: "CP1", display_name: "旧渠道" }]); await old; });
    expect(screen.queryByRole("option", { name: /旧渠道/ })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /新渠道/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: /新渠道/ }));
    await waitFor(() => expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, ""));
    expect(screen.getByText(/新渠道/, { selector: ".ant-select-selection-item-content" })).toBeInTheDocument();
  });

  it("客户较多时下拉只渲染可见选项，仍能搜索末尾客户", async () => {
    const customers = Array.from({ length: 500 }, (_, index) => ({ id: index + 1, customer_no: `C${index + 1}`, display_name: `客户${index + 1}`, status: "ACTIVE" }));
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => keyword ? customers.filter((item) => item.display_name.includes(keyword)).slice(0, 20) : customers.slice(0, 20));
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await waitFor(() => expect(select).toBeEnabled());
    await userEvent.click(select);
    await waitFor(() => expect(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").length).toBeGreaterThan(0));
    expect(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option").length).toBeLessThan(100);
    await changeAndFlushPartySearch(select, "客户500");
    expect(await screen.findByRole("option", { name: /客户500/ })).toBeInTheDocument();
  });

  it("编辑参与方可选择第500条以后的客户", async () => {
    const first = Array.from({ length: 500 }, (_, index) => ({ id: index + 1, customer_no: `C${index + 1}`, display_name: `客户${index + 1}`, status: "ACTIVE" }));
    const last = { id: 501, customer_no: "C501", display_name: "末尾客户", status: "ACTIVE" };
    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => keyword === "末尾客户" ? [last] : first.slice(0, 20));
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([]);
    const detail = { orders: [{ active_consignments: [], order_id: 22, order_no: "HS0022", order_type: "HS", customers: [], counterparties: [], events: [] }], detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] }, finance_summary: { total_expense: "0", total_income: "0" } } as unknown as AccountExecutionDetail;
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    const select = await screen.findByRole("combobox", { name: "选择卖家" });
    await userEvent.click(select);
    await changeAndFlushPartySearch(select, "末尾客户");
    expect(await screen.findByRole("option", { name: /末尾客户/ })).toBeInTheDocument();
  });

  it("编辑参与方时按订单类型提供客户或渠道方的新建与选择控件", async () => {
    const detail = {
      orders: [{ active_consignments: [],
        order_id: 22,
        order_no: "HS0022",
        order_type: "HS",
        created_at: "2026-10-15T10:19:00",
        customers: [],
        counterparties: [],
        events: [],
      }],
      detail_view: { operation_rows: [], finance_rows: [], execution_rows: [], lifecycle: {}, order_notes: "-", parties: [], extras: [] },
      finance_summary: { total_expense: "0.00", total_income: "0.00" },
    } as unknown as AccountExecutionDetail;

    vi.spyOn(customersApi, "options").mockImplementation(async (keyword) => [{ id: 1, customer_no: "C001", display_name: "买家A" }, { id: 2, customer_no: "C002", display_name: "卖家B" }].filter((item) => !keyword || item.display_name.includes(keyword)));
    vi.spyOn(counterpartiesApi, "options").mockResolvedValue([] as never);
    renderApp(<OrderDetail row={account} detail={detail} contextOrderId={22} loading={false} editing={account} employees={[]} />);
    await settleFieldConfig();

    const customerSelect = screen.getByRole("combobox", { name: "选择卖家" });
    await userEvent.click(customerSelect);
    await waitFor(() => expect(screen.getByRole("option", { name: /买家A/ })).toBeInTheDocument());
    await userEvent.type(customerSelect, "买家A");
    expect(await screen.findByRole("option", { name: /买家A/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("option", { name: /卖家B/ })).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "选择买家" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "选择合作方" })).toBeNull();

  });

});
