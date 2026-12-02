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
  it("账号离开库存后重新读取订单详情时不使用售出前缓存", async () => {
    const { result } = renderHook(() => useExecutionCache({
      setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn(),
    }));
    await act(async () => { await result.current.loadOrderExecution(21, 1); });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    act(() => result.current.removeFromInventory(sellDetail.account.id));
    await act(async () => { await result.current.loadOrderExecution(21, 1); });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2);
  });
  it("移除库存账号时清除该账号关联订单的展开状态", () => {
    const removed = { current: new Set<number>() };
    const { result } = renderHook(() => useExecutionCache({
      setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: (id) => { removed.current.add(id); },
    }));
    act(() => result.current.expandTo(["21:1", "23:1", "22:2", "21:11"]));
    act(() => result.current.removeFromInventory(1));
    expect(result.current.expandedOrderIds).toEqual(["22:2", "21:11"]);
    expect(removed.current.has(1)).toBe(true);
  });
  it("连续输入库存搜索词只查询最终内容", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    expect(screen.getByRole("button", { name: "搜索库存账号" })).toBeEnabled();
    const search = screen.getByRole("searchbox", { name: "搜索库存账号" });
    fireEvent.change(search, { target: { value: "a" } });
    fireEvent.change(search, { target: { value: "ac" } });
    fireEvent.change(search, { target: { value: "acc" } });
    expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1));
    expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "acc", offset: 0 }));
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    await ui.click(screen.getByRole("button", { name: "搜索库存账号" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "acc" })));
  });

  it("输入搜索词后等待期间忽略旧库存结果", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof stocksApi.inventoryLedger>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof stocksApi.inventoryLedger>>>((resolve) => { finishOld = resolve; });
    vi.mocked(stocksApi.inventoryLedger).mockReturnValueOnce(oldRequest).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索库存账号" }), { target: { value: "新条件" } });
    await act(async () => finishOld(inventoryLedgerResponse([{
      account: inStockRow,
      order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }]) as never));
    expect(screen.queryByText("acc-1")).not.toBeInTheDocument();
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "新条件" })));
  });

  it.each([
    { option: /千寻（上架于/, button: "确认下架" },
    { option: /本系统（上架于/, button: "确认出库" },
  ])("同一账号刷新后 $button 完成仍正常关闭", async ({ option, button }) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(pending as never);
    const onSystemOffsale = vi.fn().mockReturnValue(pending);
    const onClose = vi.fn();
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    await ui.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(button === "确认下架" ? ordersApi.postEvent : onSystemOffsale).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("下架原因")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "下架平台" })).toBeDisabled();
    rerender(<OrderPlatformOffsaleModal account={{ ...consignmentRow }} records={records} onClose={onClose} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />);
    await act(async () => finish());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("平台记录刷新时保留已选择的代挂出库模式", async () => {
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    expect(screen.getByRole("button", { name: "确认出库" })).toBeInTheDocument();
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />);
    expect(screen.getByRole("button", { name: "确认出库" })).toBeInTheDocument();
  });

  it("代挂出库重试复用草稿键和下架时间", async () => {
    const onSystemOffsale = vi.fn().mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce(undefined);
    renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    expect(await screen.findByText(/网络超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    await waitFor(() => expect(onSystemOffsale).toHaveBeenCalledTimes(2));
    const [first, retry] = onSystemOffsale.mock.calls;
    expect(retry[0]).toEqual(first[0]);
    expect(first[0].idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
  });

  it("已选择的平台记录消失后提交时提示重新选择", async () => {
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />);
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    expect(await screen.findByText("该上架记录已不存在，请重新选择下架平台")).toBeInTheDocument();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("上一单下架完成后，不清空新订单的下架表单", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const records = consignmentListings(consignmentDetail.orders);
    const onClose = vi.fn();
    const onChanged = vi.fn();
    const onSystemOffsale = vi.fn();
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "第一单下架");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    const second = { ...consignmentRow, id: 2, source_order_id: 99, game_account: "acc-2" } as Account;
    rerender(<OrderPlatformOffsaleModal account={second} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    expect(screen.getByRole("button", { name: "确认下架" })).not.toHaveClass("ant-btn-loading");
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    expect(screen.getByRole("button", { name: "确认下架" })).toHaveClass("ant-btn-loading");
    rerender(<OrderPlatformOffsaleModal account={second} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    fireEvent.change(screen.getByLabelText("下架原因"), { target: { value: "第二单草稿" } });
    await act(async () => finish({} as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("下架原因")).toHaveValue("第二单草稿");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  it("桌面库存表格上方直接展示后端账号统计", async () => {
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([{
        account: inStockRow,
        order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-15", account_id: 1, account_status: "WAITING", status: "ACTIVE" },
      }], {
        total: 2,
        facet_total: 2,
        type_counts: { RECOVERY: 2 },
        game_types: ["王者荣耀"],
        stats: { account_count: 1, in_transit_cost: "-12.34", over_7d_count: 0, over_30d_count: 0 },
      }) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    const stats = screen.getByText("在库账号").closest(".ui-stat-row")!;
    expect(stats).toBeVisible();
    expect(stats.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const card = screen.getByText("在库账号").closest(".ui-stat");
    expect(screen.getByText("在途成本").closest(".ui-stat")).toHaveTextContent("-12.34");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText("1")).toBeInTheDocument();
  });

  it("库存中心可按已停用的入库负责人筛选", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 2, username: "former", display_name: "历史员工", is_active: false }]);
    await openPanel([inStockRow]);

    const filter = screen.getByRole("combobox", { name: "入库负责人筛选" });
    await ui.click(filter);
    await ui.click(screen.getByText("历史员工", { selector: ".ant-select-item-option-content" }));

    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger)).toHaveBeenLastCalledWith(
      expect.objectContaining({ inventory_operator_ids: [2] }),
    ));
  });

  it("库存类型数量标明搜索和日期不影响分类数", async () => {
    await openPanel([inStockRow]);
    await ui.hover(screen.getByLabelText("库存类型数量说明"));
    expect(await screen.findByText(/分类数量不受关键词和日期筛选影响/)).toBeVisible();
  });

  it.each(["employee", "operator"])("手机点击库存进入详情，%s 只能在有权限的操作菜单中售出", async (user) => {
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
    if (user === "operator") {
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

  it("库存超期深链按库龄筛选", async () => {
    mockMobileViewport();
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderInventory("employee", { initialAgeGtDays: 30 });

    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger)).toHaveBeenCalledWith(
      expect.objectContaining({ age_gt_days: 30 }),
    ));
    const toggle = screen.getByRole("button", { name: "筛选 · 1" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "库存库龄筛选" })).toBeNull();
    await ui.click(toggle);
    await ui.click(screen.getByRole("combobox", { name: "库存库龄筛选" }));
    await ui.click(await screen.findByText("全部库龄", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger).mock.lastCall?.[0]).not.toHaveProperty("age_gt_days"));
    await ui.click(screen.getByRole("button", { name: "筛选" }));
    expect(screen.queryByRole("combobox", { name: "库存库龄筛选" })).toBeNull();
  });

  it("运营 → 描述：打开描述编辑弹窗", async () => {
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "描述");
    expect((await screen.findAllByText("描述")).length).toBeGreaterThan(0);
  });

  it("运营 → 作图：打开图片编辑弹窗", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [] } as unknown as AccountExecutionDetail);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "作图");
    expect((await screen.findAllByText("作图")).length).toBeGreaterThan(0);
  });

  it("轻量库存行打开作图时先读取完整账号并保留已有图片", async () => {
    const fullAccount = { ...inStockRow, account_images: ["data:image/png;base64,cHJvZmlsZQ=="] };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: fullAccount, orders: [] } as unknown as AccountExecutionDetail);
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    await openPanel([{ ...inStockRow, account_images: null }]);
    await clickOperation(rowOf(1), "作图");
    const modal = await screen.findByRole("dialog");
    expect(await within(modal).findByRole("img", { name: "作图1" })).toHaveAttribute("src", "data:image/png;base64,cHJvZmlsZQ==");
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(21, { fresh: true });
    await ui.click(within(modal).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(21, expect.objectContaining({
      profile: { account_images: ["data:image/png;base64,cHJvZmlsZQ=="] },
    })));
  });

  it("非代挂在库账号不展示下架入口", async () => {
    await openPanel([inStockRow]);
    await ui.click(within(rowOf(1)).getByRole("button", { name: "运营" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByText("下架")).toBeNull();
  });

  it("取消弹窗要求退回金额和收款账户，并按填写值冲销", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    const cancelRow = (await screen.findByText("acc-1")).closest("tr") as HTMLElement;
    await clickOperation(cancelRow, "取消");

    const modal = await screen.findByRole("dialog");
    const amount = within(modal).getByLabelText("退回金额");
    // 弹窗默认值直接取后端 cancellable_amount（不再由前端按 amount − 已冲销 算）。
    expect((amount as HTMLInputElement).value).toBe("100.00");

    await ui.clear(amount);
    await ui.type(amount, "80");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "   ");
    expect(within(modal).getByText(/按实际退回金额冲销/)).toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: /确认冲销/ }));
    expect(await within(modal).findByText("请填写取消原因")).toBeInTheDocument();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
    await ui.clear(within(modal).getByLabelText("取消原因"));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消");
    await ui.click(within(modal).getByRole("button", { name: /确认冲销/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ amount: "80", pool_id: 3, offset_event_id: 31 }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("回收账号全额取消入库后提示退出库存", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    await ui.clear(within(modal).getByLabelText("退回金额"));
    await ui.type(within(modal).getByLabelText("退回金额"), "100");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消入库回归");
    await ui.click(within(modal).getByRole("button", { name: /确认冲销/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.objectContaining({ amount: "100", pool_id: 3 }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("入库已取消，账号已退出库存"));
  });

  it("未售出账号没有买入流水时可零退款取消", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ active_consignments: [], order_id: 21, order_type: "HS", status: "ACTIVE", events: [] }] } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.click(within(modal).getByRole("button", { name: "确认冲销" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.objectContaining({ amount: "0.00", reason: "取消交易" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.not.objectContaining({ pool_id: expect.anything() }), expect.stringMatching(/^[0-9a-f]{32}$/));
  });

  it("库存取消入库重试复用草稿键与下架时间", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ order_id: 21, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }] } as never);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    vi.mocked(ordersApi.inventoryOffsale).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({ ok: true });
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.click(within(modal).getByRole("button", { name: "确认冲销" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    expect(await within(modal).findByText(/网络超时/)).toBeInTheDocument();
    await waitFor(() => expect(within(modal).getByRole("button", { name: "确认冲销" })).not.toHaveClass("ant-btn-loading"));
    await ui.click(within(modal).getByRole("button", { name: "确认冲销" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(ordersApi.inventoryOffsale).mock.calls;
    expect(retry).toEqual(first);
    expect(first[2]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("库存取消入库使用退款表单字段并过滤已清空的值", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVREFUND" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "取消凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ] : []);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ active_consignments: [],
      order_id: 21, order_type: "HS", status: "ACTIVE", events: [],
    }] } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await ui.click(within(modal).getByRole("button", { name: "确认冲销" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.objectContaining({ amount: "0.00", form_extra: { receipt: "凭据A" } }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(orderFormFieldsApi.list).toHaveBeenCalledWith("INVREFUND", true);
  });

  it.each([
    { mode: "平台下架", option: /千寻（上架于/, button: "确认下架" },
    { mode: "代挂出库", option: /本系统（上架于/, button: "确认出库" },
  ])("$mode 显示其他板块字段并过滤清空的值", async ({ button, option }) => {
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({ FINANCE: "下架补充资料" });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVOID" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "下架凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ] : []);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(within(modal).getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("下架原因"), "交易结束");
    await ui.type(await within(modal).findByLabelText("下架凭据"), "凭据A");
    expect(await within(modal).findByText("下架补充资料")).toBeInTheDocument();
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await ui.click(within(modal).getByRole("button", { name: button }));
    const request = button === "确认下架" ? ordersApi.postEvent : ordersApi.inventoryOffsale;
    await waitFor(() => expect(request).toHaveBeenCalled());
    const payload = vi.mocked(request).mock.calls[0][1] as { form_extra?: Record<string, unknown> };
    expect(payload.form_extra).toEqual(expect.objectContaining({ receipt: "凭据A" }));
    expect(payload.form_extra).not.toHaveProperty("optional_number");
  });

  it("代挂下架平台选项包含本系统并显示入库时间", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");

    expect(await screen.findByText("本系统")).toBeInTheDocument();
  });

  it("FE-129：无平台的初始代挂动作不生成空平台上架记录", () => {
    const records = consignmentListings([{
      order_id: 89,
      order_no: "DG-89-BASE",
      order_type: "DG",
      status: "ACTIVE",
      created_at: "2026-11-02T10:00:00",
      trade_date: "2026-11-02",
      extra_values: {},
      events: [],
      active_consignments: [],
    }] as unknown as AccountExecutionDetail["orders"]);

    expect(records).toEqual([]);
  });

  it("代挂选择本系统下架时直接取消代挂订单并退出库存中心", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    vi.mocked(ordersApi.cancel).mockResolvedValue({ status: "CANCELLED" } as never);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");

    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/本系统（上架于 2026-10-01 09:30）/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "代挂结束");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    await ui.click(screen.getByRole("button", { name: "确认出库" }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      88,
      expect.objectContaining({
        reason: "代挂结束",
        unlisted_at: expect.any(String),
      }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it.each([
    { label: "平台下架", option: /千寻（上架于/, button: "确认下架", request: ordersApi.postEvent },
    { label: "代挂出库", option: /本系统（上架于/, button: "确认出库", request: ordersApi.inventoryOffsale },
  ])("$label 提交期间防止重复操作", async ({ option, button, request }) => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    if (button === "确认下架") vi.mocked(ordersApi.postEvent).mockReturnValue(pending);
    else vi.mocked(ordersApi.inventoryOffsale).mockReturnValue(pending);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "结束上架");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    const form = screen.getByLabelText("下架原因").closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    fireEvent.submit(form);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: button })).toHaveClass("ant-btn-loading");
    await act(async () => { finish({} as never); await pending; });
  });

  it("平台下架提交填写的原因", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(88, expect.objectContaining({ reason: "平台停售", form_extra: expect.objectContaining({ consignment_event_id: 801 }) }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("平台下架后已展开的库存订单详情显示新的下架记录", async () => {
    const updatedDetail = {
      ...consignmentDetail,
      orders: [{
        ...consignmentDetail.orders[0],
        active_consignments: [],
        events: [
          ...consignmentDetail.orders[0].events,
          { id: 802, event_type: "OPERATE", operation_type: "UNLIST", reason: "平台停售", form_extra: { consignment_event_id: 801, consignment_platforms: ["千寻"], platform_unlist_scope: "PLATFORM" } },
        ],
      }],
    } as AccountExecutionDetail;
    let unlisted = false;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async () => unlisted ? updatedDetail : consignmentDetail);
    vi.mocked(ordersApi.postEvent).mockImplementationOnce(async () => { unlisted = true; return {} as never; });
    await openPanel([consignmentRow]);
    fireEvent.click(rowOf(1).querySelector(".ant-table-row-expand-icon") as Element);
    const operationSection = await waitFor(() => {
      const section = document.querySelector<HTMLElement>(".order-detail__section--operation");
      expect(section).toBeTruthy();
      return section!;
    });
    await waitFor(() => expect(within(operationSection).getByText("千寻")).toBeInTheDocument());

    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));

    await waitFor(() => {
      const section = document.querySelector<HTMLElement>(".order-detail__section--operation");
      expect(section).toBeTruthy();
      expect(within(section!).getByText("千寻 / 下架原因：平台停售")).toBeInTheDocument();
    });
  });

  it("平台下架原因不能只填写空格", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "   ");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    expect(await screen.findByText("请填写下架原因")).toBeInTheDocument();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("代挂没有外部上架记录时仍可出库来源订单", async () => {
    const account = { ...consignmentRow, source_order_id: 88 } as Account;
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      ...consignmentDetail,
      account,
      orders: [{ ...consignmentDetail.orders[0], events: [] }],
    });
    vi.mocked(ordersApi.cancel).mockResolvedValue({ status: "CANCELLED" } as never);
    await openPanel([account]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "代挂结束");
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(88, expect.objectContaining({ reason: "代挂结束" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("导出：读取明细并提示失败条数", async () => {
    const secondInStockRow = { ...inStockRow, id: 4, game_account: "acc-4" } as unknown as Account;
    await openPanel([inStockRow, secondInStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({
      blob: new Blob(["csv"]),
      failedDetailCount: 1,
    });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出完整明细" }));
    await waitFor(() => expect(stocksApi.inventoryLedgerExport).toHaveBeenCalledWith(expect.objectContaining({ mode: "full" })));
    await waitFor(() => expect(message.warning).toHaveBeenCalledWith("1 条明细读取失败，已导出其余可用字段"));
  });

  it("导出完整性未知时提示用户核对", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({ blob: new Blob(["csv"]), failedDetailCount: null });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出完整明细" }));
    await waitFor(() => expect(message.warning).toHaveBeenCalledWith("导出已完成，明细完整性无法确认，请核对文件"));
  });

  it("可见列导出不依赖明细失败计数", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({ blob: new Blob(["csv"]), failedDetailCount: null });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出页面可见列" }));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("库存数据已导出"));
  });

  it("导出成功后给出完成反馈", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({ blob: new Blob(["csv"]), failedDetailCount: 0 });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出页面可见列" }));
    await waitFor(() => expect(stocksApi.inventoryLedgerExport).toHaveBeenCalledWith(expect.objectContaining({ mode: "visible" })));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("库存数据已导出"));
  });

});
