import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { OrdersPage } from "@/business/OrdersPage";
import { UnboundOrderDetail } from "@/business/shared/order_detail/UnboundOrderDetail";

import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { employeesApi } from "@/shared/api/org.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { orderCashflowDetails, inventoryLedgerResponse, orderLedgerSummary, pageResponse } from "@fixtures/shared/api/api-responses";
const installmentListFixture = vi.fn<(params?: import("@/shared/api/installments.api").InstallmentListParams) => Promise<import("@/shared/api/types/installments").Installment[]>>();
let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orderCashflows.api");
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

// 订单台账测试不覆盖库存面板本身；库存面板有独立回归，主页面测试用轻量桩避免重复挂载整套库存依赖。
vi.mock("@/business/inventory/InventoryPanel", () => ({
  InventoryPanel: ({ active = true, createAction }: { active?: boolean; createAction?: import("react").ReactNode }) => active ? <div data-testid="inventory-panel-test-stub"><div className="ant-card-head">库存中心{createAction}</div></div> : null,
}));

const orders = [
  {
    id: 1,
    order_no: "HS-2026-0001",
    order_type: "HS",
    business_type: "RECOVERY",
    trade_date: "2026-10-01",
    status: "ACTIVE",
    account_business_mode: "SELF",
    account_game_type: "原神",
    account_game_account: "seller-001",
    account_status: "WAITING",
    party_name: "卖家甲",
    party_source: "同行推荐",
    sale_amount: "1234.00",
    last_event_type: "BUY",
    inventory_operator: "入库员",
    inventory_entry_at: "2026-10-01T09:30:00",
    cost_amount: "100.00",
    sale_operator: "售卖员",
    sale_at: "2026-10-17T16:45:00",
    in_hand_time: "16天7小时15分",
  },
  { id: 2, order_no: "TH-2026-0002", order_type: "TH", business_type: "PICKUP", trade_date: "2026-10-02", status: "COMPLETED" },
];
const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

function setupLedgerApi(source: unknown[] = orders) {
  const filterRows = (params?: Parameters<typeof ordersApi.listPage>[0]) => source.filter((row) => {
    const item = row as Record<string, unknown>;
    const keyword = params?.keyword?.trim();
    if (keyword && !Object.values(item).some((value) => typeof value === "string" && value.includes(keyword))) return false;
    if (params?.order_type && item.order_type !== params.order_type) return false;
    if (params?.business_mode && item.business_mode !== params.business_mode) return false;
    if (params?.game_type && item.account_game_type !== params.game_type) return false;
    if (params?.account_status && item.account_status !== params.account_status) return false;
    return true;
  });

  vi.mocked(ordersApi.listPage).mockImplementation(async (params) => {
    const rows = filterRows(params);
    const offset = params?.offset ?? 0;
    const limit = params?.limit ?? 10;
    return pageResponse(rows.slice(offset, offset + limit), { total: rows.length, limit, offset }) as never;
  });
  vi.mocked(ordersApi.ledgerSummary).mockImplementation(async (params) => {
    const rows = filterRows(params);
    const facets = filterRows({ ...params, order_type: undefined });
    const countBy = (key: string, source = rows) => source.reduce<Record<string, number>>((counts, row) => {
      const value = (row as Record<string, unknown>)[key];
      if (typeof value === "string") counts[value] = (counts[value] ?? 0) + 1;
      return counts;
    }, {});
    return {
      total_count: rows.length,
      in_progress_count: rows.filter((row) => ["ACTIVE", "INSTALLMENT"].includes(String((row as Record<string, unknown>).status))).length,
      completed_count: rows.filter((row) => (row as Record<string, unknown>).status === "COMPLETED").length,
      cancelled_count: rows.filter((row) => (row as Record<string, unknown>).status === "CANCELLED").length,
      type_total: facets.length,
      status_counts: countBy("status"),
      type_counts: countBy("order_type", facets),
      game_types: [...new Set(rows.map((row) => (row as Record<string, unknown>).account_game_type).filter((value): value is string => typeof value === "string"))],
    } as never;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seedOptionSets();
  seedOrderFormFields();
  setupLedgerApi();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails());
  vi.mocked(customersApi.options).mockResolvedValue([]);
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
  vi.mocked(orderTypesApi.list).mockResolvedValue(types);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "管理员", is_active: true },
  ]);
  installmentListFixture.mockResolvedValue([]);
  vi.mocked(installmentsApi.page).mockImplementation(async ({ limit, offset, sort_desc, ...filters }) => {
    const rows = await installmentListFixture(filters);
    const sorted = [...rows].sort((a, b) => sort_desc ? b.id - a.id : a.id - b.id);
    return pageResponse(sorted.slice(offset, offset + limit), { total: sorted.length, limit, offset });
  });
});

async function openLedger(user?: string) {
  renderLight(<OrdersPage />, user ? { user } : undefined);
  await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
  // 全量多 worker 并发时台账加载可能超过 waitFor 默认 1s，显式放宽避免负载型 flake。
  await waitFor(() => expect(screen.getAllByText("HS-2026-0001").length).toBeGreaterThanOrEqual(1), { timeout: 10_000 });
  await waitFor(() => expect(vi.mocked(ordersApi.ledgerSummary)).toHaveBeenCalled());
}

describe("OrdersPage：四类订单台账", () => {
  it("订单详情加载失败后可在展开行重试", async () => {
    setupLedgerApi([{ ...orders[0], account_id: 1 }]);
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("详情加载失败"))
      .mockResolvedValueOnce({ account: { id: 1, stock_no: "KU_00001", game_account: "seller-001", status: "WAITING" }, orders: [{ order_id: 1, order_no: "HS-2026-0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }] } as never);
    await openLedger();
    const row = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    expect(await screen.findByText("订单详情加载失败，请重新加载")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载订单详情" }));
    expect(await screen.findByText("游戏账号信息")).toBeInTheDocument();
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2);
  });
  it("行展开直接复用库存中心的订单详情", async () => {
    setupLedgerApi([
      { ...orders[0], account_id: 1 },
      orders[1],
    ]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: {
        id: 1,
        stock_no: "KU_00001",
        game_account: "seller-001",
        game_type: "原神",
        platform: "安卓",
        status: "WAITING",
        cost_amount: "1234.00",
        created_by: "admin",
        created_at: "2026-10-01T09:30:00",
      },
      orders: [{ active_consignments: [],
        order_id: 1,
        order_no: "HS-2026-0001",
        order_type: "HS",
        trade_date: "2026-10-01",
        created_at: "2026-10-01T09:30:00",
        status: "ACTIVE",
        events: [{
          id: 11,
          event_no: "EV0011",
          event_type: "BUY",
          amount: "1234.00",
          occurred_on: "2026-10-01",
          occurred_at: "2026-10-01T10:00:00",
          portion: "PRINCIPAL",
          is_posted: true,
          operator: "admin",
        }],
      }],
    } as never);

    await openLedger();
    const row = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);

    // 与库存中心同一套详情：六个板块整块出现，而非订单摘要。
    expect(await screen.findByText("游戏账号信息")).toBeInTheDocument();
    expect(screen.getByText("运营信息")).toBeInTheDocument();
    expect(screen.getByText("资金明细")).toBeInTheDocument();
    expect(screen.getByText("操作明细")).toBeInTheDocument();
    expect(screen.getByText("参与方信息")).toBeInTheDocument();
    expect(vi.mocked(ordersApi.executionDetail)).toHaveBeenCalledWith(1, { imagePreviews: true });
  });

  it("同一账号有多张订单时，订单台账展开使用当前订单的详情上下文", async () => {
    const olderOrder = {
      ...orders[0],
      id: 8,
      order_no: "TH-2026-0174",
      order_type: "TH",
      account_id: 1,
    };
    const selectedOrder = {
      ...orders[0],
      id: 9,
      order_no: "TH-2026-0179",
      order_type: "TH",
      account_id: 1,
    };
    setupLedgerApi([olderOrder, selectedOrder]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: {
        id: 1,
        stock_no: "KU_00001",
        source_order_no: "TH-2026-0174",
        game_account: "seller-001",
        game_type: "原神",
        platform: "安卓",
        status: "WAITING",
        cost_amount: "1234.00",
        created_by: "admin",
        created_at: "2026-10-01T09:30:00",
      },
      orders: [
        { active_consignments: [],
          order_id: 8,
          order_no: "TH-2026-0174",
          order_type: "TH",
          trade_date: "2026-10-01",
          created_at: "2026-10-01T09:30:00",
          status: "ACTIVE",
          extra_values: { intermediary_platform: "旧平台" },
          events: [],
        },
        { active_consignments: [],
          order_id: 9,
          order_no: "TH-2026-0179",
          order_type: "TH",
          trade_date: "2026-10-02",
          created_at: "2026-10-02T09:30:00",
          status: "ACTIVE",
          extra_values: { intermediary_platform: "选中平台" },
          events: [],
        },
      ],
    } as never);

    renderLight(<OrdersPage />);
    await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
    await screen.findAllByText("TH-2026-0179");
    const row = screen.getAllByText("TH-2026-0179").find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);

    expect(await screen.findByText("选中平台")).toBeInTheDocument();
    expect(screen.queryByText("旧平台")).toBeNull();
  });

  // 已完成且未关联库存账号的历史单不提供编辑；其余订单继续提供行级操作。
});

describe("订单台账统一编辑入口（#15 需求1）", () => {
  let accountUi: ReturnType<typeof userEvent.setup>;

  const accountOrders = [
    {
      id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", account_id: 99,
      account_game_type: "原神", account_game_account: "seller-001", account_status: "WAITING", party_name: "卖家甲", party_source: "同行推荐",
      sale_amount: "1234.00", last_event_type: "BUY", inventory_operator: "入库员", inventory_entry_at: "2026-10-01T09:30:00", sale_operator: "售卖员", sale_at: "2026-10-17T16:45:00",
    },
    { id: 2, order_no: "TH-2026-0002", order_type: "TH", trade_date: "2026-10-02", status: "COMPLETED" },
  ];
  const accountTypes = [{ id: 1, code: "HS", name: "回收", is_active: true }];

  beforeEach(() => {
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    accountUi = userEvent.setup({ pointerEventsCheck: 0 });
    vi.clearAllMocks();
    seedOptionSets();
    seedOrderFormFields();
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse(accountOrders));
    vi.mocked(ordersApi.ledgerSummary).mockResolvedValue(orderLedgerSummary({ total_count: accountOrders.length, status_counts: { ACTIVE: 1, COMPLETED: 1 }, type_counts: { HS: 1, TH: 1 } }));
    vi.mocked(orderTypesApi.list).mockResolvedValue(accountTypes as never);
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([]) as never);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 99, stock_no: "KU_00001", game_account: "acc-99", game_type: "原神", status: "WAITING", inventory_type: "RECOVERY" },
      orders: [{ active_consignments: [], order_id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", events: [] }],
      finance_summary: { total_income: "0", total_expense: "0", net_profit: "0" },
    } as never);
  });

  it("首次编辑只读取一次订单执行详情，并同时供展开区与编辑器使用", async () => {
    renderLight(<OrdersPage />, { user: "admin" });
    await accountUi.click(await screen.findByRole("tab", { name: "订单台账" }));
    const row = (await screen.findAllByText("HS-2026-0001")).find((element) => element.closest("tr"))?.closest("tr");
    await accountUi.click(within(row as HTMLElement).getByRole("button", { name: "更多" }));
    await accountUi.click(await screen.findByRole("menuitem", { name: "编辑" }));
    await screen.findByRole("button", { name: "保存修改" });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true });
    expect(screen.getAllByRole("button", { name: "凭证上传说明" })).toHaveLength(2);
  });

  it("只读订单详情加载员工列表并回显交付操作人", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 99, stock_no: "KU_00001", game_account: "acc-99", game_type: "原神", status: "WAITING", inventory_type: "RECOVERY" },
      orders: [{ active_consignments: [], order_id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", extra_values: { delivery_responsible_ids: [1] }, events: [] }],
      finance_summary: { total_income: "0", total_expense: "0", net_profit: "0" },
    } as never);
    renderLight(<OrdersPage />, { user: "admin" });
    await accountUi.click(await screen.findByRole("tab", { name: "订单台账" }));
    const row = (await screen.findAllByText("HS-2026-0001")).find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    await waitFor(() => expect(screen.getByText("管理员")).toBeInTheDocument());
    expect(screen.queryByText("操作人信息加载中")).toBeNull();
  });

  it("详情请求未返回时展开后编辑也复用同一请求", async () => {
    const detail = {
      account: { id: 99, stock_no: "KU_00001", game_account: "acc-99", game_type: "原神", status: "WAITING", inventory_type: "RECOVERY" },
      orders: [{ active_consignments: [], order_id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", events: [] }],
      finance_summary: { total_income: "0", total_expense: "0", net_profit: "0" },
    };
    let resolveFirst: (value: unknown) => void = () => undefined;
    const firstRequest = new Promise((resolve) => { resolveFirst = resolve; });
    vi.mocked(ordersApi.executionDetail).mockImplementationOnce(() => firstRequest as never).mockResolvedValueOnce(detail as never);
    renderLight(<OrdersPage />, { user: "admin" });
    await accountUi.click(await screen.findByRole("tab", { name: "订单台账" }));
    const row = (await screen.findAllByText("HS-2026-0001")).find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1));
    const refreshedRow = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))!.closest("tr")!;
    await accountUi.click(within(refreshedRow).getByRole("button", { name: "更多" }));
    await accountUi.click(await screen.findByRole("menuitem", { name: "编辑" }));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1));
    resolveFirst(detail);
    await screen.findByRole("button", { name: "保存修改" });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
  });

  it("未关联库存账号的订单不显示「编辑账号」入口", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", account_game_type: "原神", account_game_account: "seller-001", account_status: "WAITING" },
      { id: 2, order_no: "TH-2026-0002", order_type: "TH", trade_date: "2026-10-02", status: "COMPLETED", profit_allocation_allowed: true },
    ]) as never);
    renderLight(<OrdersPage />, { user: "admin" });
    await accountUi.click(await screen.findByRole("tab", { name: "订单台账" }));
    await waitFor(() => expect(screen.getAllByText("TH-2026-0002").length).toBeGreaterThanOrEqual(1));
    expect(screen.queryAllByRole("button", { name: "编辑账号" }).length).toBe(0);
    const completed = within(screen.getByText("TH-2026-0002").closest("tr")!);
    expect(completed.getByRole("button", { name: "分润配置" })).toBeEnabled();
    await accountUi.click(completed.getByRole("button", { name: "更多" }));
    const menu = within(await screen.findByRole("menu"));
    for (const label of ["资金收支", "登记退款"]) {
      expect(menu.getByRole("menuitem", { name: label })).toBeInTheDocument();
    }
    for (const label of ["运营", "编辑账号", "编辑", "分润配置"]) {
      expect(menu.queryByRole("menuitem", { name: label })).toBeNull();
    }
  });

  it("未绑定库存的历史订单展开时仍可查看订单与资金明细", async () => {
    const seededFields = vi.mocked(orderFormFieldsApi.list).getMockImplementation()!;
    let renamed = false;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope, includeInactive) => {
      const defaults = await seededFields(scope, includeInactive);
      return scope === "HS" ? [...defaults,
        { id: 901, order_type_code: "HS", field_key: "priority_level", label: renamed ? "调整后优先等级" : "优先等级", field_type: "SELECT", options: [{ value: "HIGH", label: "高" }], required: false, is_active: true, sort_order: 901, locked: false, is_custom: true, section: "BUSINESS" },
        { id: 902, order_type_code: "HS", field_key: "account_tag", label: "账号标签", field_type: "TEXT", required: false, is_active: true, sort_order: 902, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
        { id: 903, order_type_code: "HS", field_key: "legacy_flag", label: "历史标记", field_type: "BOOLEAN", required: false, is_active: false, sort_order: 903, locked: false, is_custom: true, section: "BUSINESS" },
      ] : defaults;
    });
    vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([
      { id: 2, order_no: "HS-2026-0002", order_type: "HS", trade_date: "2026-10-02", status: "ACTIVE", account_id: null },
    ]) as never);
    vi.mocked(ordersApi.get).mockResolvedValue({
      id: 2, order_no: "HS-2026-0002", order_type: "HS", trade_date: "2026-10-02", status: "ACTIVE",
      account_id: null, note: "导入订单备注", account_snapshot: {
        game_account: "历史账号", channel_region: "历史区服", bound_phone: "13800000000",
        has_secondary: false, account_description: "历史账号描述", extra_values: { account_tag: "账号历史标签" },
      },
      form_extra: { priority_level: "HIGH", legacy_flag: false, removed_field: "已删除字段历史值", business_responsible_ids: [1] },
      events: [], cashflows: [{ flow_no: "SR00123", pool_id: 1, occurred_on: "2026-10-03", direction: "IN", category: "OTHER", amount: "25.00", operator: "admin" }], rebates: [],
    } as never);
    renderLight(<OrdersPage />, { user: "admin" });
    await accountUi.click(await screen.findByRole("tab", { name: "订单台账" }));
    const row = (await screen.findByText("HS-2026-0002")).closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    expect(await screen.findByText("导入订单备注")).toBeInTheDocument();
    expect(screen.getByText("历史账号")).toBeInTheDocument();
    expect(screen.getByText("历史区服")).toBeInTheDocument();
    expect(screen.getByText("13800000000")).toBeInTheDocument();
    expect(screen.getByText("无")).toBeInTheDocument();
    expect(screen.getByText("历史账号描述")).toBeInTheDocument();
    expect(await screen.findByText("优先等级")).toBeInTheDocument();
    expect(screen.getByText("高")).toBeInTheDocument();
    expect(screen.getByText("账号标签")).toBeInTheDocument();
    expect(screen.getByText("账号历史标签")).toBeInTheDocument();
    expect(screen.getByText("历史标记")).toBeInTheDocument();
    expect(screen.getByText("否")).toBeInTheDocument();
    expect(screen.getByText("removed_field")).toBeInTheDocument();
    expect(screen.getByText("已删除字段历史值")).toBeInTheDocument();
    expect(screen.queryByText("business_responsible_ids")).toBeNull();
    expect(screen.getByText("SR00123")).toBeInTheDocument();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
    renamed = true;
    act(() => notifyReferenceDataChanged("formFields"));
    expect(await screen.findByText("调整后优先等级")).toBeInTheDocument();
  });

  it("台账行刷新后，同一笔无库存订单重新读取资金明细", async () => {
    const row = { id: 2, order_no: "HS0002", order_type: "HS", trade_date: "2026-10-02", status: "ACTIVE" };
    const flow = { flow_no: "SR00123", pool_id: 1, occurred_on: "2026-10-03", direction: "IN", category: "OTHER", source_type: "MANUAL", amount: "25.00", operator: "admin" };
    vi.mocked(ordersApi.get).mockResolvedValueOnce({ ...row, cashflows: [] })
      .mockResolvedValueOnce({ ...row, cashflows: [flow] });
    const { rerender } = renderLight(<UnboundOrderDetail orderId={row.id} ledgerRow={row} />);
    await screen.findByText("资金明细");
    rerender(<UnboundOrderDetail orderId={row.id} ledgerRow={{ ...row }} />);
    expect(await screen.findByText("SR00123")).toBeInTheDocument();
  });

  it("历史订单字段配置加载失败时保留订单信息并可重试", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({
      id: 2, order_no: "HS-2026-0002", order_type: "HS", trade_date: "2026-10-02", status: "ACTIVE",
      account_id: null, account_snapshot: { game_account: "历史账号" }, form_extra: { priority_note: "已核对" },
      events: [], cashflows: [], rebates: [],
    } as never);
    vi.mocked(orderFormFieldsApi.list).mockRejectedValueOnce(new Error("配置暂不可用")).mockResolvedValueOnce([
      { id: 901, order_type_code: "HS", field_key: "priority_note", label: "核对状态", field_type: "TEXT", required: false, is_active: true, sort_order: 901, locked: false, is_custom: true },
    ]);
    renderLight(<UnboundOrderDetail orderId={2} />, { user: "admin" });
    expect(await screen.findByText("历史账号")).toBeInTheDocument();
    expect(await screen.findByText(/字段配置加载失败/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("核对状态")).toBeInTheDocument();
    expect(screen.getByText("已核对")).toBeInTheDocument();
  });
});
