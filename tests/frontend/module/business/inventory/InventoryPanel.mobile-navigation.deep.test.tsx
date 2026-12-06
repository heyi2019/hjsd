import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/useExecutionCache";
import { consignmentListings } from "@/business/shared/operations/consignment-logic";
import { OrderPlatformOffsaleModal } from "@/business/shared/operations/offsale-modal";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { inventoryLedgerResponse } from "@fixtures/api-responses";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";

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

let ui: ReturnType<typeof userEvent.setup>;

const inStockRow = {
  id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1", platform: "安卓",
  status: "WAITING", inventory_status: "IN_STOCK", inventory_type: "RECOVERY", cost_amount: "100.00", buy_date: "2026-10-01",
  created_by: "admin", created_at: "2026-10-01T09:30:00", account_description: "初始描述",
} as unknown as Account;

const soldRow = {
  id: 2, source_order_no: "HS-2026-0002", game_account: "acc-2", platform: "安卓",
  status: "SOLD", inventory_type: "RECOVERY", cost_amount: "200.00", buy_date: "2026-10-02",
  created_by: "admin", created_at: "2026-10-02T09:30:00",
} as unknown as Account;

const sellDetail = {
  account: soldRow,
  orders: [
    { active_consignments: [],
      order_id: 55,
      status: "COMPLETED",
      events: [{ id: 901, event_type: "SELL", amount: "500.00", portion: "PRINCIPAL", occurred_on: "2026-10-05", is_posted: true }],
    },
  ],
} as unknown as AccountExecutionDetail;

const consignmentRow = {
  ...inStockRow,
  source_order_id: 88,
  inventory_type: "CONSIGNMENT",
} as unknown as Account;

const consignmentDetail = {
  account: consignmentRow,
  orders: [{
    order_id: 88,
    order_no: "DG-88",
    order_type: "DG",
    status: "ACTIVE",
    created_at: "2026-10-29T03:54:00",
    trade_date: "2026-10-29",
    active_consignments: [{ event_id: 801, platform: "千寻", price: null, listed_at: "2026-10-29T03:54:00" }],
    events: [{
      id: 801,
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT",
      form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-10-29T03:54" },
    }],
  }],
} as unknown as AccountExecutionDetail;

function activeStockDetail(account: Account): AccountExecutionDetail {
  return {
    account,
    orders: [{
      order_id: account.source_order_id!, order_no: account.source_order_no!, order_type: "HS",
      trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [], operator: "admin",
    }],
    finance_summary: { cashflow_income: "0", rebate_income: "0", total_income: "0", total_expense: "100", net_amount: "-100" },
    detail_view: { execution_rows: [], finance_rows: [], operation_rows: [], lifecycle: {}, parties: [], extras: [], order_notes: "" },
  };
}

function renderInventory(user: string, props: ComponentProps<typeof InventoryPanel> = {}) {
  return renderLight(
    <MemoryRouter initialEntries={["/business/inventory"]}><InventoryPanel {...props} /></MemoryRouter>,
    { user },
  );
}

async function openPanel(rows: Account[], user = "admin") {
  vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse(rows.map((row) => ({
      account: row,
      order: {
        id: row.source_order_id ?? row.id,
        order_no: row.source_order_no ?? `HS-${row.id}`,
        order_type: row.inventory_type === "CONSIGNMENT" ? "DG" : "HS",
        trade_date: "2026-10-15",
        account_id: row.id,
        account_status: "WAITING",
        status: "ACTIVE",
      },
    })), {
      type_counts: { RECOVERY: rows.length },
      game_types: ["王者荣耀"],
      stats: { account_count: rows.length, in_transit_cost: "100.00", over_7d_count: 0, over_30d_count: 0 },
    }) as never);
  renderInventory(user);
  if (!window.matchMedia("(max-width: 640px)").matches) await screen.findByRole("table");
}

function mockMobileViewport() {
  const media = window.matchMedia("(max-width: 640px)");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
  }));
}

function rowOf(id: number): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  const row = rows.find((r) => r.textContent?.includes(`acc-${id}`));
  return row as HTMLElement;
}

async function clickOperation(row: HTMLElement, item: string) {
  if (item === "取消") {
    await ui.click(within(row).getByRole("button", { name: "取消" }));
    return;
  }
  await ui.click(within(row).getByRole("button", { name: "运营" }));
  // 菜单项文本可能与行内按钮/弹窗标题重名，必须限定在 role=menu 内点击
  await ui.click(within(await screen.findByRole("menu")).getByText(item));
}

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async () => []);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  URL.createObjectURL = vi.fn().mockReturnValue("blob:mock");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  seedOptionSets();
  vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
  vi.mocked(installmentsApi.cancel).mockResolvedValue({} as never);
  vi.mocked(ordersApi.postEvent).mockResolvedValue({} as never);
  vi.mocked(ordersApi.inventoryOffsale).mockResolvedValue({ ok: true });
  vi.mocked(ordersApi.executionDetail).mockResolvedValue(sellDetail);
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue([]);
  vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValue({ blob: new Blob(["csv"]), failedDetailCount: 0 });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "info").mockImplementation((() => undefined) as never);
});

describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("手机统计项可筛选在途成本", async () => {
    mockMobileViewport();
    await openPanel([inStockRow]);
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, offset: 0 })));
    expect(screen.getByText("当前筛选结果 · 超过 7 天")).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: /超30天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 30, offset: 0 })));
    await ui.click(await screen.findByRole("button", { name: /在库账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.not.objectContaining({ age_gt_days: 30 })));
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7 })));
    await ui.click(await screen.findByRole("button", { name: /在途成本/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, nonzero_transit_cost: true, offset: 0 })));
    expect(screen.getByRole("button", { name: "清除在途成本筛选" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "在途成本明细" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "清除在途成本筛选" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.not.objectContaining({ nonzero_transit_cost: true })));

  });
  it.each(["admin", "operator", "employee", "finance", "auditor"])("手机点击库存进入详情，%s 只能在有权限的操作菜单中售出", async (user) => {
    mockMobileViewport();
    const account = { ...inStockRow, game_type: "王者荣耀", stock_no: "KU_00001", inventory_age_days: 12 };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(activeStockDetail(account));
    await openPanel([account], user);
    const entry = await screen.findByRole("button", { name: /KU_00001.*HS-2026-0001/ });
    expect(entry).toHaveTextContent("王者荣耀");
    expect(entry).toHaveTextContent("acc-1");
    expect(entry).toHaveTextContent(/12\s*天/);
    expect(entry).toHaveTextContent("100");
    const stats = screen.getByText("在库账号").closest(".ui-stat-row")!;
    const search = screen.getByRole("searchbox", { name: "搜索库存账号" });
    expect(search.compareDocumentPosition(stats) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stats.compareDocumentPosition(entry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "售出" })).toBeNull();

    await ui.click(entry);
    expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
    expect(screen.queryByRole("searchbox", { name: "搜索库存账号" })).toBeNull();
    expect(screen.queryByRole("button", { name: "售出" })).toBeNull();
    const action = screen.queryByRole("button", { name: "操作" });
    if (user === "admin" || user === "operator") {
      await ui.click(action!);
      await ui.click(within(await screen.findByRole("menu")).getByText("售出"));
      expect(await screen.findByRole("dialog", { name: "售出回收账号" })).toBeVisible();
    } else if (action) {
      await ui.click(action);
      expect(within(await screen.findByRole("menu")).queryByText("售出")).toBeNull();
    }
  });

  it("手机库存摘要和操作入口遵循隐藏列配置", async () => {
    mockMobileViewport();
    const scope = { code: "INVENTORY", label: "库存中心" };
    const account = { ...inStockRow, stock_no: "KU_00001" };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(activeStockDetail(account));
    await openPanel([account], "operator");
    const entry = await screen.findByRole("button", { name: /KU_00001.*HS-2026-0001/ });
    try {
      act(() => updateListColumnScope({ ...scope, columns: [
        { key: "account_game_account", label: "游戏账号/产品", locked: false, is_visible: false, sort_order: 0 },
        { key: "actions", label: "操作", locked: false, is_visible: false, sort_order: 1 },
      ] }));
      expect(entry).not.toHaveTextContent("acc-1");
      await ui.click(entry);
      expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
    } finally {
      act(() => updateListColumnScope({ ...scope, columns: [] }));
    }
  });

  it("手机返回库存列表时保留搜索、库龄和第二页的记录", async () => {
    mockMobileViewport();
    const second = { ...inStockRow, id: 2, stock_no: "KU_00002", game_account: "acc-2", source_order_id: 22, source_order_no: "HS0022" };
    const ledger = vi.mocked(stocksApi.inventoryLedger);
    ledger.mockImplementation(async ({ offset }) => {
      const account = offset === 10 ? second : { ...inStockRow, stock_no: "KU_00001" };
      return inventoryLedgerResponse([{
        account,
        order: { id: account.source_order_id, order_no: account.source_order_no, order_type: "HS", account_id: account.id, status: "ACTIVE" },
      }], { total: 11 }) as never;
    });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(activeStockDetail(second));
    renderInventory("employee", { initialAgeGtDays: 7 });

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索库存账号" }), { target: { value: "acc" } });
    await waitFor(() => expect(ledger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, keyword: "acc", offset: 0 })));
    const next = document.querySelector(".ant-pagination-next");
    expect(next).not.toBeNull();
    await ui.click(next!);
    const entry = await screen.findByRole("button", { name: /KU_00002.*HS0022/ });
    await ui.click(entry);
    expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "返回库存列表" }));

    expect(await screen.findByRole("button", { name: /KU_00002.*HS0022/ })).toBeVisible();
    expect(screen.getByRole("searchbox", { name: "搜索库存账号" })).toHaveValue("acc");
    expect(screen.getByRole("button", { name: "筛选 · 1" })).toBeVisible();
    expect(ledger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, keyword: "acc", offset: 10 }));
  });

  it("手机直达库存详情时能加载当前列表页之外的账号并返回列表", async () => {
    mockMobileViewport();
    const account = { ...inStockRow, id: 2, stock_no: "KU_00002", game_account: "acc-target", source_order_id: 22, source_order_no: "HS0022" };
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([{
      account: inStockRow,
      order: { id: 21, order_no: "HS0021", order_type: "HS", account_id: inStockRow.id, status: "ACTIVE" },
    }], { total: 11 }) as never);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(activeStockDetail(account));
    renderLight(
      <MemoryRouter initialEntries={["/business/inventory/22/2"]}><InventoryPanel /></MemoryRouter>,
      { user: "employee" },
    );

    expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
    expect((await screen.findAllByText("acc-target"))[0]).toBeVisible();
    expect(screen.queryByRole("searchbox", { name: "搜索库存账号" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "返回库存列表" }));
    expect(await screen.findByRole("button", { name: /HS0021/ })).toBeVisible();
  });

  it.each([
    { inventoryStatus: "IN_STOCK", orderStatus: "COMPLETED" },
    { inventoryStatus: "OUT_OF_STOCK", orderStatus: "ACTIVE" },
  ])("手机直达已离开库存台账的 $inventoryStatus / $orderStatus 记录没有操作入口", async ({ inventoryStatus, orderStatus }) => {
    mockMobileViewport();
    const account = { ...inStockRow, id: 2, inventory_status: inventoryStatus, source_order_id: 28, source_order_no: "HS0028" };
    const execution = activeStockDetail(account);
    execution.orders = [{ ...execution.orders[0], order_id: 22, order_no: "HS0022", status: orderStatus }];
    let finish!: (value: AccountExecutionDetail) => void;
    vi.mocked(ordersApi.executionDetail).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderLight(
      <MemoryRouter initialEntries={["/business/inventory/22/2"]}><InventoryPanel /></MemoryRouter>,
      { user: "operator" },
    );
    await screen.findByRole("heading", { name: "库存详情" });
    await act(async () => finish(execution));
    expect(screen.getByText("未找到这条库存")).toBeVisible();
    expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
  });

  it("手机库存空结果可清空搜索和深链库龄，按原排序查看第一页", async () => {
    mockMobileViewport();
    const ledger = vi.mocked(stocksApi.inventoryLedger);
    const item = {
      account: inStockRow,
      order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    };
    ledger.mockImplementation(async (params) => inventoryLedgerResponse(
      params.age_gt_days || params.keyword ? [] : [item],
    ) as never);
    const onNavigate = vi.fn();
    renderInventory("employee", { initialAgeGtDays: 30, onNavigate });

    await ui.click(screen.getByRole("button", { name: "筛选 · 1" }));
    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    const search = screen.getByRole("searchbox", { name: "搜索库存账号" });
    fireEvent.change(search, { target: { value: "查无此号" } });
    await waitFor(() => expect(ledger).toHaveBeenLastCalledWith(expect.objectContaining({
      age_gt_days: 30, keyword: "查无此号", sort_desc: false,
    })));
    expect(await screen.findByText("没有符合条件的库存")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空查询条件" }));

    expect(await screen.findByText("acc-1")).toBeVisible();
    expect(onNavigate).toHaveBeenCalledWith("business", "inventory");
    expect(search).toHaveValue("");
    expect(screen.getByRole("button", { name: "筛选" })).toHaveAttribute("aria-expanded", "false");
    const restoredQuery = ledger.mock.lastCall?.[0];
    expect(restoredQuery).toMatchObject({ offset: 0, sort_desc: false });
    expect(restoredQuery?.keyword).toBeUndefined();
    expect(restoredQuery?.age_gt_days).toBeUndefined();
  });

  it("手机库存空结果区分真实空库和查询失败，两者均无清空入口", async () => {
    mockMobileViewport();
    const ledger = vi.mocked(stocksApi.inventoryLedger);
    ledger.mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderInventory("employee");

    expect(await screen.findByText("暂无账号")).toBeVisible();
    expect(screen.queryByRole("button", { name: "清空查询条件" })).toBeNull();
    ledger.mockRejectedValueOnce(new Error("测试查询失败"));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索库存账号" }), { target: { value: "失败查询" } });
    expect(await screen.findByText("库存数据不可用，请点击重新加载")).toBeVisible();
    expect(screen.queryByRole("button", { name: "清空查询条件" })).toBeNull();
  });


});
