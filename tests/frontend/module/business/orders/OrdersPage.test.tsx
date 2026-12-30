import { ui, setupOrderLedger, openLedger, installmentListFixture } from "@fixtures/business/orders/orderLedgerSetup";
import { verifyFileExport } from "@fixtures/shared/fileExport";
import { useLedgerExport } from "@/business/orders/ledger/exporting/useLedgerExport";
import { renderLedgerRowActions, type LedgerActionContext } from "@/business/orders/ledger/actions/OrdersLedgerRowActions";
import type { Order } from "@/shared/api/types/orders";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { renderLight } from "@fixtures/shared/render";
import { H5OrdersList } from "@h5/business/orders/ledger/H5OrdersList";
import { OrdersPage } from "@/business/OrdersPage";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { readListDefaults, updateListColumnScope } from "@/shared/lib/lists/listColumns";
import { BusinessSearch } from "@/business/shared/businessSearch";
import { useLedgerList } from "@/business/orders/ledger/query/useLedgerList";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { customersApi } from "@/shared/api/customers.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { poolsApi } from "@/shared/api/pools.api";
import { installmentTotals, orderLedgerSummary, pageResponse } from "@fixtures/shared/api/api-responses";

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
vi.mock("@/shared/api/stocks.api");

// 订单台账测试不覆盖库存面板本身；库存面板有独立回归，主页面测试用轻量桩避免重复挂载整套库存依赖。
vi.mock("@/business/inventory/InventoryPanel", () => ({
  InventoryPanel: ({ active = true, createAction }: { active?: boolean; createAction?: import("react").ReactNode }) => active ? <div data-testid="inventory-panel-test-stub"><div className="ant-card-head">库存中心{createAction}</div></div> : null,
}));

const { orders, setupLedgerApi } = setupOrderLedger("list");

async function openMore(row: HTMLElement) {
  await ui.click(within(row).getByRole("button", { name: "更多" }));
  return within(await screen.findByRole("menu"));
}

async function openOperations(row: HTMLElement) {
  const menu = await openMore(row);
  await ui.click(menu.getByRole("menuitem", { name: "运营" }));
}

describe("OrdersPage：四类订单台账", () => {
  it("订单首屏就绪后只预读相邻授权页签的列表配置，不提前取分期业务数据", async () => {
    setupLedgerApi();
    renderLight(<OrdersPage initialTab="ledger" />, { user: "admin" });
    await screen.findByText("HS-2026-0001", {}, { timeout: 5000 });
    await waitFor(() => {
      expect(listColumnsApi.all).toHaveBeenCalledWith("INSTALLMENT");
      expect(listColumnsApi.all).toHaveBeenCalledWith("INVENTORY");
    }, { timeout: 3000 });
    expect(installmentListFixture).not.toHaveBeenCalled();
    expect(installmentsApi.totals).not.toHaveBeenCalled();
  });

  it("桌面订单页签只在鼠标主键按下时预读，点击接手列表和统计各一次", async () => {
    setupLedgerApi();
    renderLight(<OrdersPage initialTab="inventory" />, { user: "admin" });
    const tab = await screen.findByRole("tab", { name: "订单台账" });
    await act(async () => { await readListDefaults("LEDGER"); });
    fireEvent.mouseEnter(tab);
    fireEvent.pointerDown(tab, { pointerType: "touch", button: 0 });
    fireEvent.pointerDown(tab, { pointerType: "mouse", button: 2 });
    expect(ordersApi.listPage).not.toHaveBeenCalled();
    await ui.pointer({ keys: "[MouseLeft>]", target: tab });
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
    await ui.pointer({ keys: "[/MouseLeft]", target: tab });
    await screen.findByText("HS-2026-0001");
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
  });

  it("客户名称可打开对应客户详情", async () => {
    setupLedgerApi([{ ...orders[0], customers: [{ id: 12, name: "卖家甲", role: "SELLER" }, { id: 13, name: "买家乙", role: "BUYER" }] }]);
    function LocationProbe() { const location = useLocation(); return <span data-testid="location">{location.pathname + location.search}</span>; }
    renderLight(<MemoryRouter><OrdersPage /><LocationProbe /></MemoryRouter>, { user: "admin" });
    await ui.click(await screen.findByRole("tab", { name: "订单台账" }));
    await screen.findByText("HS-2026-0001", {}, { timeout: 5000 });
    expect(screen.getByRole("link", { name: "卖家甲" })).toHaveAttribute("href", "/customers?customer_id=12");
    expect(screen.getByRole("link", { name: "买家乙" })).toHaveAttribute("href", "/customers?customer_id=13");
    await ui.click(screen.getByRole("link", { name: "买家乙" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/customers?customer_id=13");
  });
  it("无客户查看权限时名称不提供详情入口", async () => {
    setupLedgerApi([{ ...orders[0], customers: [{ id: 12, name: "卖家甲", role: "SELLER" }] }]);
    await openLedger("viewer");
    expect(screen.getByText(/卖家甲/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "卖家甲" })).toBeNull();
  });
  it("回收订单缺少卖方客户时可补关联", async () => {
    vi.mocked(customersApi.options).mockResolvedValue([{ id: 9, customer_no: "KH0009", display_name: "补关联客户" }] as never);
    vi.mocked(ordersApi.addCustomerRole).mockResolvedValue({} as never);
    await openLedger("admin");
    await ui.click(screen.getByRole("button", { name: "补关联客户 HS-2026-0001" }));
    const dialog = await screen.findByRole("dialog", { name: "补关联客户 · HS-2026-0001" });
    await ui.click(within(dialog).getByRole("combobox", { name: "客户" }));
    await screen.findByText("KH0009 · 补关联客户", { selector: ".ant-select-item-option-content" });
    vi.mocked(customersApi.options).mockRejectedValueOnce(new Error("搜索失败"));
    const search = within(dialog).getByRole("combobox");
    fireEvent.change(search, { target: { value: "客户" } });
    const retry = await within(dialog).findByRole("button", { name: "重新加载" });
    expect(screen.queryByText("KH0009 · 补关联客户", { selector: ".ant-select-item-option-content" })).toBeNull();
    await ui.click(retry);
    expect(customersApi.options).toHaveBeenLastCalledWith("客户");
    await ui.click(search);
    await ui.click(await screen.findByText("KH0009 · 补关联客户", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(dialog).getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(ordersApi.addCustomerRole).toHaveBeenCalledWith(1, 9, "SELLER"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "补关联客户 · HS-2026-0001" })).not.toBeInTheDocument());
  });

  it("无订单编辑权限时仍可看到客户待关联状态", async () => {
    await openLedger("viewer");
    expect(screen.getByText("待关联", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "补关联客户 HS-2026-0001" })).not.toBeInTheDocument();
  });

  it("提号订单缺少供货方时可以补关联", async () => {
    setupLedgerApi([orders[0], { ...orders[1], supplier_linked: false }]);
    vi.mocked(counterpartiesApi.options).mockResolvedValue([{ id: 8, counterparty_no: "CP0008", display_name: "补关联供货方" }] as never);
    vi.mocked(ordersApi.addCounterpartyRole).mockResolvedValue({} as never);
    await openLedger("admin");
    await ui.click(screen.getByRole("button", { name: "补关联供货方 TH-2026-0002" }));
    const dialog = await screen.findByRole("dialog", { name: "补关联供货方 · TH-2026-0002" });
    await waitFor(() => expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, ""));
    await ui.click(within(dialog).getByRole("combobox", { name: "供货方" }));
    await ui.click(await screen.findByText("CP0008 · 补关联供货方", { selector: ".ant-select-item-option-content" }));
    await ui.click(within(dialog).getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(ordersApi.addCounterpartyRole).toHaveBeenCalledWith(2, 8));
  });

  it("搜索无结果时提示调整条件，清除关键词后恢复订单", async () => {
    await openLedger("admin");
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索订单" }), { target: { value: "无匹配订单" } });
    expect(await screen.findByText("没有符合条件的订单，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空订单筛选条件" }));
    expect(screen.getByRole("searchbox", { name: "搜索订单" })).toHaveFocus();
    expect(screen.getByRole("searchbox", { name: "搜索订单" })).toHaveValue("");
    expect(await screen.findByText("HS-2026-0001")).toBeVisible();
  });
  it("手机订单搜索无结果可清空筛选并恢复原列表", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("max-width: 640px") }));
    renderLight(<MemoryRouter initialEntries={["/business/ledger"]}><OrdersPage initialTab="ledger" /></MemoryRouter>, { user: "admin" });
    await screen.findByText("HS-2026-0001");
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索订单" }), { target: { value: "无匹配" } });
    expect(await screen.findByText("没有符合条件的订单")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空订单筛选条件" }));
    expect(await screen.findByText("HS-2026-0001")).toBeVisible();
  });
  it("订单列表和统计响应异常时显示错误并可重试", async () => {
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce({ items: null, total: 1 } as never);
    vi.mocked(ordersApi.ledgerSummary).mockResolvedValueOnce({ ...orderLedgerSummary(), game_types: null } as never);
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><span>{ledger.loadError?.message}</span><span>{ledger.summaryError?.message}</span>
        <button onClick={() => void ledger.load()}>重试数据</button></>;
    }
    renderLight(<Probe />, { user: "admin" });
    expect(await screen.findByText("列表数据不完整，请重新加载")).toBeInTheDocument();
    expect(await screen.findByText("订单统计数据不完整，请重新加载")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重试数据" }));
    await waitFor(() => expect(screen.queryByText("订单统计数据不完整，请重新加载")).not.toBeInTheDocument());
    expect(screen.queryByText("列表数据不完整，请重新加载")).not.toBeInTheDocument();
  });

  it("从工作台进入本人订单时按指定期间查询列表和汇总", async () => {
    function Probe({ active, mine = false }: { active: boolean; mine?: boolean }) {
      const ledger = useLedgerList({ active, initialMine: mine, initialFilters: mine
        ? { tradeDateFrom: "2026-11-16", tradeDateTo: "2026-12-15" } : undefined });
      return <button onClick={() => { ledger.setGameTypeFilter("旧游戏"); ledger.setKeyword("HS0099"); }}>筛选历史订单</button>;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "筛选历史订单" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({ keyword: "HS0099" }), expect.any(AbortSignal)));
    view.rerender(<Probe active={false} />);
    view.rerender(<Probe active mine />);
    for (const api of [ordersApi.listPage, ordersApi.ledgerSummary]) {
      await waitFor(() => expect(vi.mocked(api).mock.lastCall?.[0]).toEqual(expect.objectContaining({
        mine: true, trade_date_from: "2026-11-16", trade_date_to: "2026-12-15",
      })));
      const calls = vi.mocked(api).mock.calls;
      const query = calls[calls.length - 1]?.[0];
      expect(query).not.toHaveProperty("keyword");
      expect(query).not.toHaveProperty("game_type");
    }
  });

  it("订单台账停用或卸载后旧刷新回调不再发起请求", async () => {
    let reload!: () => Promise<void>;
    function Probe({ active }: { active: boolean }) {
      const ledger = useLedgerList({ active, initialMine: false });
      reload = ledger.load;
      return <span>{ledger.loading ? "加载中" : "已加载"}</span>;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalled());
    await waitFor(() => expect(ordersApi.ledgerSummary).toHaveBeenCalled());
    const oldReload = reload;
    view.rerender(<Probe active={false} />);
    const before = [vi.mocked(ordersApi.listPage).mock.calls.length, vi.mocked(ordersApi.ledgerSummary).mock.calls.length];
    await act(async () => { await oldReload(); });
    expect([vi.mocked(ordersApi.listPage).mock.calls.length, vi.mocked(ordersApi.ledgerSummary).mock.calls.length]).toEqual(before);
    view.unmount();
    await act(async () => { await oldReload(); });
    expect([vi.mocked(ordersApi.listPage).mock.calls.length, vi.mocked(ordersApi.ledgerSummary).mock.calls.length]).toEqual(before);
  });
  it.each([
    ["admin", true], ["operator", true], ["employee", false],
    ["finance", false], ["auditor", false], ["viewer", false],
  ] as const)("%s 手机订单详情按权限显示操作", async (role, allowed) => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const order = { ...orders[0], account_id: 99, profit_allocation_allowed: true };
    setupLedgerApi([order]);
    vi.mocked(ordersApi.ledgerRow).mockResolvedValue(order as never);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 99, status: "WAITING", inventory_type: "RECOVERY" },
      orders: [{ order_id: 1, order_no: "HS-2026-0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    } as never);
    const view = renderLight(<MemoryRouter initialEntries={["/business/ledger/1"]}><OrdersPage initialTab="ledger" /></MemoryRouter>, { user: role });
    await screen.findByRole("heading", { name: "订单详情" });
    const action = screen.queryByRole("button", { name: "操作" });
    expect(Boolean(action)).toBe(allowed || role === "employee");
    if (action) {
      await ui.click(action);
      const menu = await screen.findByRole("menu");
      for (const name of ["售出", "返点", "资金收支", "编辑", "取消入库"]) {
        expect(Boolean(within(menu).queryByRole("menuitem", { name }))).toBe(allowed);
      }
      expect(Boolean(within(menu).queryByRole("menuitem", { name: "分润配置" }))).toBe(role === "admin");
      expect(Boolean(within(menu).queryByRole("menuitem", { name: "查看分润" }))).toBe(role !== "admin");
    }
    view.unmount();
    matchMedia.mockRestore();
  });

  it("手机从资金明细直达单笔订单时不加载台账列表和统计", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const order = { ...orders[0], account_id: 99, profit_allocation_allowed: true };
    setupLedgerApi([order]);
    vi.mocked(ordersApi.ledgerRow).mockResolvedValue(order as never);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 99, status: "WAITING", inventory_type: "RECOVERY" },
      orders: [{ order_id: 1, order_no: "HS-2026-0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    } as never);
    vi.mocked(employeesApi.list).mockClear();
    const view = renderLight(<MemoryRouter initialEntries={[{
      pathname: "/business/ledger/1", state: { h5Parent: "/funds?tab=cashflows" },
    }]}><OrdersPage initialTab="ledger" /></MemoryRouter>, { user: "admin" });
    try {
      await screen.findByRole("heading", { name: "订单详情" });
      await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1));
      expect(ordersApi.ledgerRow).toHaveBeenCalledTimes(1);
      expect(ordersApi.listPage).not.toHaveBeenCalled();
      expect(ordersApi.ledgerSummary).not.toHaveBeenCalled();
      const delivery = await screen.findByText("交付信息", { selector: "summary" });
      expect(employeesApi.list).not.toHaveBeenCalled();
      await ui.click(delivery);
      await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(1));
      await ui.click(screen.getByText("资金明细", { selector: "summary" }));
      await waitFor(() => expect(orderCashflowsApi.listDetails).toHaveBeenCalledTimes(1));
      expect(employeesApi.list).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      matchMedia.mockRestore();
    }
  });

  it.each([["admin", true], ["operator", true], ["employee", false], ["finance", false], ["auditor", false], ["viewer", false]] as const)("%s 订单动作入口与事件及导出权限一致", async (role, allowed) => {
    setupLedgerApi([{ ...orders[0], account_id: 99 }]);
    await openLedger(role);
    const row = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))!.closest("tr") as HTMLElement;
    expect(Boolean(within(row).queryByRole("button", { name: "售出" }))).toBe(allowed);
    expect(Boolean(within(row).queryByRole("button", { name: "更多" }))).toBe(allowed);
    if (allowed) {
      const menu = await openMore(row);
      expect(menu.getByRole("menuitem", { name: "运营" })).toBeInTheDocument();
    }
    expect(Boolean(screen.queryByRole("button", { name: "导出" }))).toBe(["admin", "operator", "finance", "auditor"].includes(role));
  });
  it("分润状态列和筛选联动", async () => {
    setupLedgerApi([{ ...orders[0], status: "COMPLETED", allocation_status: "allocated" }, { ...orders[1], allocation_status: "pending" }]);
    await openLedger("admin");
    expect(screen.getByRole("columnheader", { name: "分润状态" })).toBeVisible();
    const row = screen.getByText("HS-2026-0001").closest("tr")!;
    expect(within(row).getByText("已分润")).toBeVisible();
    await ui.click(screen.getByRole("combobox", { name: "分润状态筛选" }));
    await ui.click(screen.getByRole("option", { name: "未分润" }));
    await waitFor(() => expect(screen.queryByText("HS-2026-0001")).not.toBeInTheDocument());
    expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ allocation_status: "pending", include_summary: true }), expect.any(AbortSignal));
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
  });

  it("手机未分润按筛选总数计数，保存后刷新失败保留原列表，重试确认清零才提示完成", async () => {
    let ledger!: ReturnType<typeof useLedgerList>;
    function Probe() {
      ledger = useLedgerList({ active: true, initialMine: false, mobile: true });
      return <H5OrdersList rows={ledger.orders} columns={[{ dataIndex: "order_no" }, { dataIndex: "allocation_status" }]}
        pendingAllocation={ledger.allocationStatus === "pending"} allocationComplete={ledger.allocationComplete}
        loading={ledger.loading} error={Boolean(ledger.loadError)} page={ledger.page} pageSize={10}
        total={ledger.pageTotal} onReload={ledger.load} onOpen={() => {}} onAllocation={() => {}} onPageChange={() => {}} />;
    }
    renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(ledger.orders.length).toBeGreaterThan(0));
    const row: Order = { ...orders[0], allocation_status: "pending", profit_allocation_allowed: true };
    const empty = { ...pageResponse<Order>([]), summary: orderLedgerSummary({ total_count: 0 }) };
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce(empty);
    act(() => ledger.setAllocationStatus("pending"));
    await waitFor(() => expect(ledger.orders).toHaveLength(0));
    expect(screen.queryByText("当前筛选下已全部分润")).toBeNull();
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce({ ...pageResponse([row], { total: 13 }), summary: orderLedgerSummary({ total_count: 13 }) });
    await act(() => ledger.load());
    expect(screen.getByText("剩余未分润 13 笔")).toBeVisible();
    vi.mocked(ordersApi.listPage).mockRejectedValueOnce(new Error("刷新失败"));
    await act(() => ledger.reloadAfterAllocation(row.id));
    expect(screen.getByText("刷新失败，当前显示上次结果")).toBeVisible();
    expect(screen.getByRole("button", { name: "未分润，打开分润" })).toBeDisabled();
    expect(screen.queryByText("当前筛选下已全部分润")).toBeNull();
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce(empty);
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("当前筛选下已全部分润")).toBeVisible();
    expect(ledger.orders).toHaveLength(0);
    expect(ledger.allocationStatus).toBe("pending");
  });

  it("手机订单切换筛选后请求失败不保留上一筛选的记录", async () => {
    let ledger!: ReturnType<typeof useLedgerList>;
    function Probe() {
      ledger = useLedgerList({ active: true, initialMine: false, mobile: true });
      return null;
    }
    renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(ledger.orders.length).toBeGreaterThan(0));
    vi.mocked(ordersApi.listPage).mockRejectedValueOnce(new Error("读取失败"));
    act(() => ledger.setAllocationStatus("pending"));
    await waitFor(() => expect(ledger.loadError).not.toBeNull());
    expect(ledger.orders).toHaveLength(0);
    expect(ledger.pageTotal).toBe(0);
    expect(ledger.allocationComplete).toBe(false);
  });

  it("分润筛选和写后刷新合并统计，翻页排序只取列表，旧响应不能覆盖新统计", async () => {
    let ledger!: ReturnType<typeof useLedgerList>;
    function Probe() {
      ledger = useLedgerList({ active: true, initialMine: false });
      return null;
    }
    renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(ledger.ledgerSummary).not.toBeNull());
    vi.mocked(ordersApi.ledgerSummary).mockClear();
    let resolveOld!: (page: never) => void;
    vi.mocked(ordersApi.listPage).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    act(() => ledger.setAllocationStatus("pending"));
    const page = { ...pageResponse([], { total: 150 }), summary: orderLedgerSummary({ total_count: 150 }) };
    vi.mocked(ordersApi.listPage).mockImplementation(async params => params?.include_summary ? page : pageResponse([], { total: 150 }));
    act(() => ledger.setAllocationStatus("allocated"));
    await waitFor(() => expect(ledger.ledgerSummary?.total_count).toBe(150));
    await act(async () => resolveOld({ ...page, summary: orderLedgerSummary({ total_count: 3 }) } as never));
    expect(ledger.ledgerSummary?.total_count).toBe(150);
    for (const change of [() => ledger.setPage(2), () => ledger.setLedgerSortDesc(!ledger.ledgerSortDesc)]) {
      vi.mocked(ordersApi.listPage).mockClear();
      await act(async () => change());
      expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
      expect(vi.mocked(ordersApi.listPage).mock.calls[0][0]?.include_summary).toBeFalsy();
      expect(ledger.ledgerSummary?.total_count).toBe(150);
    }
    await act(async () => ledger.load());
    expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ allocation_status: "allocated", include_summary: true }), expect.any(AbortSignal));
    expect(ordersApi.ledgerSummary).not.toHaveBeenCalled();
  });

  it("筛选失败后清除旧订单，避免在新条件下操作旧结果", async () => {
    await openLedger("admin");
    vi.mocked(ordersApi.listPage).mockRejectedValue(new Error("订单查询失败"));
    fireEvent.change(screen.getByLabelText("搜索订单"), { target: { value: "不存在" } });
    await ui.click(screen.getByRole("button", { name: "执行订单搜索" }));
    expect(await screen.findByText(/订单查询失败/)).toBeVisible();
    expect(screen.queryByText(/订单数据不可用/)).toBeNull();
    expect(screen.queryByText("HS-2026-0001")).not.toBeInTheDocument();
  });

  it("刷新同时更新统计，末页不足时回到有效页，普通翻页不重读统计", async () => {
    const rows = Array.from({ length: 11 }, (_, index) => ({
      ...orders[0], id: index + 1, order_no: `HS-ITEM-${index + 1}`,
    }));
    setupLedgerApi(rows);
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><button onClick={() => ledger.setPage(2)}>第二页</button>
        <button onClick={() => void ledger.load()}>刷新</button>
        <span>{`页码:${ledger.page}`}</span><span>{`统计:${ledger.ledgerSummary?.total_count ?? "等待"}`}</span>
        <span>{ledger.orders.map((item) => item.order_no).join(",")}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await screen.findByText("统计:11");
    await ui.click(screen.getByRole("button", { name: "第二页" }));
    await screen.findByText("HS-ITEM-11");
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
    rows.pop();
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("页码:1");
    expect(await screen.findByText("统计:10")).toBeVisible();
    expect(screen.getByText(/HS-ITEM-1,/)).toBeVisible();
  });

  it("切换订单状态时保留统计并只刷新列表", async () => {
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><button onClick={() => ledger.setOrderStatusFilter("COMPLETED")}>已完成</button>
        <span>{`统计:${ledger.ledgerSummary?.total_count ?? "等待"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await screen.findByText("统计:2");
    vi.mocked(ordersApi.ledgerSummary).mockImplementation(() => new Promise(() => {}));
    await ui.click(screen.getByRole("button", { name: "已完成" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ status: "COMPLETED" }), expect.any(AbortSignal)));
    expect(screen.getByText("统计:2")).toBeVisible();
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
  });

  it("订单写入完成后刷新当前筛选和统计，不恢复写入前的视图", async () => {
    let finishWrite: (() => Promise<void>) | undefined;
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><button onClick={() => { finishWrite = ledger.load; }}>开始写入</button>
        <button onClick={() => ledger.setOrderTypeFilter("TH")}>筛选提号</button>
        <button onClick={() => void finishWrite?.()}>写入完成</button>
        <span>{`订单:${ledger.orders.map((item) => item.order_no).join(",")}`}</span>
        <span>{`统计:${ledger.ledgerSummary?.total_count ?? "等待"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await screen.findByText("订单:HS-2026-0001,TH-2026-0002");
    await ui.click(screen.getByRole("button", { name: "开始写入" }));
    await ui.click(screen.getByRole("button", { name: "筛选提号" }));
    await screen.findByText("订单:TH-2026-0002");
    await screen.findByText("统计:1");
    const previousCalls = vi.mocked(ordersApi.listPage).mock.calls.length;
    await ui.click(screen.getByRole("button", { name: "写入完成" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledTimes(previousCalls + 1));
    expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ order_type: "TH" }), expect.any(AbortSignal));
    expect(ordersApi.ledgerSummary).toHaveBeenLastCalledWith(expect.objectContaining({ order_type: "TH" }), expect.any(AbortSignal));
    expect(screen.getByText("订单:TH-2026-0002")).toBeInTheDocument();
  });

  it("较早的统计响应不能覆盖刷新后的统计", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof ordersApi.ledgerSummary>>) => void;
    vi.mocked(ordersApi.ledgerSummary).mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    vi.mocked(ordersApi.ledgerSummary).mockResolvedValueOnce(orderLedgerSummary({ total_count: 3 }));
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><button onClick={() => void ledger.load()}>刷新</button>
        <span>{`统计:${ledger.ledgerSummary?.total_count ?? "等待"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1));
    const previous = vi.mocked(ordersApi.ledgerSummary).mock.lastCall?.[1];
    expect(previous?.aborted).toBe(false);
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("统计:3")).toBeVisible();
    expect(previous?.aborted).toBe(true);
    expect(vi.mocked(ordersApi.ledgerSummary).mock.lastCall?.[1]?.aborted).toBe(false);
    await act(async () => finishOld(orderLedgerSummary({ total_count: 1 })));
    expect(screen.getByText("统计:3")).toBeVisible();
  });
  it("汇总加载及失败时类型计数显示占位符", async () => {
    let rejectSummary!: (error: Error) => void;
    vi.mocked(ordersApi.ledgerSummary).mockImplementation(() => new Promise((_resolve, reject) => { rejectSummary = reject; }));
    renderLight(<OrdersPage initialTab="ledger" />);
    await waitFor(() => expect(ordersApi.ledgerSummary).toHaveBeenCalled());
    expect(screen.getByText("全部 —")).toBeInTheDocument();
    await act(async () => rejectSummary(new Error("汇总加载失败")));
    expect(screen.getByText("全部 —")).toBeInTheDocument();
    expect(screen.queryByText("全部 0")).not.toBeInTheDocument();
  });

  it("一次粘贴完整单号立即查订单和统计，不再追加延时搜索", async () => {
    await openLedger("admin");
    vi.mocked(ordersApi.listPage).mockClear().mockReturnValueOnce(new Promise(() => {}));
    vi.mocked(ordersApi.ledgerSummary).mockClear();
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.change(screen.getByLabelText("搜索订单"), { target: { value: "HS0001" } });
      });
      expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({ keyword: "HS0001" }), expect.any(AbortSignal));
      fireEvent.click(screen.getByRole("button", { name: "执行订单搜索" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("点击搜索立即查询当前关键词和统计", async () => {
    vi.useFakeTimers();
    try {
      await act(async () => { renderLight(<OrdersPage initialTab="ledger" />); });
      vi.mocked(ordersApi.listPage).mockClear();
      vi.mocked(ordersApi.ledgerSummary).mockClear();
      fireEvent.change(screen.getByRole("searchbox", { name: "搜索订单" }), { target: { value: "HS" } });
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "执行订单搜索" })); });
      expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({ keyword: "HS" }), expect.any(AbortSignal));
      expect(ordersApi.ledgerSummary).toHaveBeenCalledWith(expect.objectContaining({ keyword: "HS" }), expect.any(AbortSignal));
    } finally { vi.useRealTimers(); }
  });
  it("分期页仅在业务中心激活时加载并在返回时刷新", async () => {
    vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals());
    const view = renderLight(<OrdersPage initialTab="collections" active={false} />);
    await act(async () => {});
    expect(installmentListFixture).not.toHaveBeenCalled();
    expect(installmentsApi.totals).not.toHaveBeenCalled();
    view.rerender(<OrdersPage initialTab="collections" active />);
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalledTimes(1), { timeout: 15000 });
    expect(installmentsApi.totals).toHaveBeenCalledTimes(1);
    view.rerender(<OrdersPage initialTab="collections" active={false} initialInstallmentStatus="OVERDUE" />);
    await act(async () => {});
    expect(installmentListFixture).toHaveBeenCalledTimes(1);
    view.rerender(<OrdersPage initialTab="collections" active initialInstallmentStatus="OVERDUE" />);
    await waitFor(() => expect(installmentListFixture).toHaveBeenCalledTimes(2));
    expect(installmentListFixture).toHaveBeenLastCalledWith(expect.objectContaining({ status: "OVERDUE" }));
    expect(installmentsApi.totals).toHaveBeenCalledTimes(2);
  });

  it("分期与回款切回保留面板并重新读取合计", async () => {
    vi.mocked(installmentsApi.totals).mockResolvedValue(installmentTotals());
    renderLight(<OrdersPage initialTab="collections" />);
    await waitFor(() => expect(installmentsApi.totals).toHaveBeenCalledTimes(1), { timeout: 15000 });
    const panel = screen.getByRole("tabpanel", { name: "分期与回款" });
    await ui.click(screen.getByRole("tab", { name: "库存中心" }));
    expect(panel).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "分期与回款" }));
    await waitFor(() => expect(installmentsApi.totals).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("tabpanel", { name: "分期与回款" })).toBe(panel);
  });

  it("台账同一筛选返回恢复滚动位置，切换搜索词后不套用旧位置", async () => {
    setupLedgerApi(orders);
    function Probe({ active }: { active: boolean }) {
      const list = useLedgerList({ active, initialMine: false });
      return <span>{list.loading ? "读取中" : "已就绪"}</span>;
    }
    const panel = (active: boolean, keyword: string) => <BusinessSearch.Provider value={{ keyword, setKeyword: vi.fn() }}>
      <Probe active={active} />
    </BusinessSearch.Provider>;
    const view = renderLight(panel(true, ""), { user: "admin" });
    const body = document.body;
    const original = body.scrollTop;
    try {
      await screen.findByText("已就绪");
      body.scrollTop = 260;
      fireEvent.scroll(body);
      view.rerender(panel(false, ""));
      body.scrollTop = 0;
      view.rerender(panel(true, ""));
      expect(body.scrollTop).toBe(260);
      view.rerender(panel(false, ""));
      body.scrollTop = 0;
      view.rerender(panel(true, "其他订单"));
      expect(body.scrollTop).toBe(0);
    } finally {
      body.scrollTop = original;
    }
  });

  it("其他业务页签换了搜索词后回到订单台账，首次查询从第一页开始", async () => {
    setupLedgerApi(Array.from({ length: 22 }, (_, i) => ({ ...orders[0], id: i + 1, order_no: `HS-MATCH-${i + 1}` })));
    function Probe({ active }: { active: boolean }) {
      const ledger = useLedgerList({ active, initialMine: false });
      return <><button onClick={() => ledger.setPage(2)}>翻页</button><span>{ledger.orders[0]?.order_no}</span></>;
    }
    const panel = (active: boolean, keyword: string) => <BusinessSearch.Provider value={{ keyword, setKeyword: vi.fn() }}>
      <Probe active={active} />
    </BusinessSearch.Provider>;
    const view = renderLight(panel(true, ""), { user: "admin" });
    await screen.findByText("HS-MATCH-1");
    await ui.click(screen.getByText("翻页"));
    await screen.findByText("HS-MATCH-11");
    view.rerender(panel(false, "MATCH"));
    vi.mocked(ordersApi.listPage).mockClear();
    view.rerender(panel(true, "MATCH"));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalled());
    expect(vi.mocked(ordersApi.listPage).mock.calls[0][0]).toMatchObject({ keyword: "MATCH", offset: 0 });
    expect(await screen.findByText("HS-MATCH-1")).toBeVisible();
  });

  it.each([false, true])("只带起始日或截止日时订单空列表提供清除筛选入口，手机模式 %s", async mobile => {
    if (mobile) {
      const media = window.matchMedia("");
      vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...media, media: query, matches: query.includes("max-width: 640px") }));
    }
    const date = mobile ? { tradeDateTo: "2020-01-01" } : { tradeDateFrom: "2030-01-01" };
    vi.mocked(ordersApi.listPage).mockResolvedValueOnce(pageResponse([]));
    renderLight(<OrdersPage initialTab="ledger" initialLedgerFilters={date} />, { user: "admin" });
    await act(async () => { await vi.dynamicImportSettled(); });
    const clear = await screen.findByRole("button", { name: "清空订单筛选条件" });
    expect(screen.queryByText("暂无业务订单")).toBeNull();
    await ui.click(clear);
    expect(await screen.findByText("HS-2026-0001")).toBeVisible();
    expect(vi.mocked(ordersApi.listPage).mock.lastCall?.[0]).toMatchObject({
      trade_date_from: undefined, trade_date_to: undefined, offset: 0,
    });
  });

  it("订单台账翻页时请求并展示后端第二页", async () => {
    const rows = Array.from({ length: 11 }, (_, index) => ({
      ...orders[0], id: index + 1, order_no: index === 10 ? "HS-PAGE2" : `HS-PAGE1-${index}`,
    }));
    setupLedgerApi(rows);
    renderLight(<OrdersPage initialTab="ledger" />, { user: "admin" });
    await screen.findByText("HS-PAGE1-0");
    await ui.click(screen.getByTitle("2"));
    expect(await screen.findByText("HS-PAGE2")).toBeVisible();
    expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), expect.any(AbortSignal));
    expect(screen.queryByText("HS-PAGE1-0")).toBeNull();
    await ui.click(screen.getByRole("tab", { name: "库存中心" }));
    vi.mocked(ordersApi.listPage).mockClear();
    await ui.click(screen.getByRole("tab", { name: "订单台账" }));
    expect(await screen.findByText("HS-PAGE2")).toBeVisible();
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), expect.any(AbortSignal));
  });

  it("进入订单台账立即加载列表和统计，输入关键词时合并请求", async () => {
    vi.useFakeTimers();
    try {
      await act(async () => { renderLight(<OrdersPage initialTab="ledger" />); });
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
      expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
      await act(async () => {
        fireEvent.change(screen.getByLabelText("搜索订单"), { target: { value: "H" } });
        fireEvent.change(screen.getByLabelText("搜索订单"), { target: { value: "HS" } });
      });
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
      expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(249); });
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(2);
      expect(ordersApi.ledgerSummary).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS" }), expect.any(AbortSignal));
      expect(ordersApi.listPage).toHaveBeenCalledTimes(2);
      expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS", offset: 0 }), expect.any(AbortSignal));
      await act(async () => { fireEvent.click(screen.getByRole("radio", { name: "回收 1" })); });
      expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(3);
      expect(ordersApi.ledgerSummary).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS", order_type: "HS" }), expect.any(AbortSignal));
      expect(ordersApi.listPage).toHaveBeenCalledTimes(3);
      expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS", order_type: "HS" }), expect.any(AbortSignal));
    } finally {
      vi.useRealTimers();
    }
  });

  it("输入订单关键词后等待期间忽略旧列表结果", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof ordersApi.listPage>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof ordersApi.listPage>>>((resolve) => { finishOld = resolve; });
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(pending);
    renderLight(<OrdersPage initialTab="ledger" />);
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("搜索订单"), { target: { value: "TH-2026" } });
    await act(async () => finishOld(pageResponse(orders) as never));
    expect(screen.queryByText("HS-2026-0001")).not.toBeInTheDocument();
    expect(await screen.findByText("TH-2026-0002")).toBeVisible();
  });

  // 默认夹具、只读静态 DOM，合并外壳和已下线能力边界断言，避免重复挂载。
  it("切离订单台账后，迟到的资金收支请求不能在库存页或返回时开窗", async () => {
    const order = { ...orders[0], account_id: 7 } as Order;
    let release!: (order: Order) => void;
    setupLedgerApi([order]);
    vi.mocked(ordersApi.get).mockImplementationOnce(() => new Promise<Order>((resolve) => { release = resolve; }));
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "资金账户", status: "ACTIVE" }] as never);
    await openLedger("admin");
    const menu = await openMore(screen.getByText(order.order_no).closest("tr")!);
    await ui.click(menu.getByRole("menuitem", { name: "资金收支" }));
    expect(ordersApi.get).toHaveBeenCalledWith(order.id);
    const inventory = screen.getByRole("tab", { name: "库存中心" });
    await ui.click(inventory);
    await waitFor(() => expect(inventory).toHaveAttribute("aria-selected", "true"));
    await act(async () => release(order));
    expect(screen.queryByRole("dialog")).toBeNull();
    await ui.click(screen.getByRole("tab", { name: "订单台账" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    vi.mocked(ordersApi.get).mockResolvedValueOnce(order);
    const next = await openMore((await screen.findByText(order.order_no)).closest("tr")!);
    await ui.click(next.getByRole("menuitem", { name: "资金收支" }));
    expect(await screen.findByRole("dialog", { name: "资金收支 · " + order.order_no })).toBeVisible();
  });

  it("业务中心外壳：默认进库存中心、页签只留三视图", async () => {
    renderLight(<OrdersPage />);

    const inventoryTab = await screen.findByRole("tab", { name: "库存中心" });
    expect(inventoryTab).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "业务总览" })).toBeNull();

    expect(await screen.findByRole("tab", { name: "订单台账" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "业务台账" })).toBeNull();

    for (const label of ["库存中心", "订单台账", "分期与回款"]) {
      expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("tab", { name: "返点" })).toBeNull();

    expect(screen.queryByText("关联筛选")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "关联状态筛选" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "关联" })).toBeNull();
  });

  it("库存切到订单后暂停，返回时复用原面板", async () => {
    setupLedgerApi([]);
    renderLight(<OrdersPage />);
    const panel = (await screen.findByTestId("inventory-panel-test-stub")).closest('[role="tabpanel"]');
    expect(panel).not.toBeNull();
    await ui.click(screen.getByRole("tab", { name: "订单台账" }));
    await waitFor(() => expect(screen.queryByTestId("inventory-panel-test-stub")).toBeNull());
    expect(panel).toBeInTheDocument();
    await ui.click(screen.getByRole("tab", { name: "库存中心" }));
    expect((await screen.findByTestId("inventory-panel-test-stub")).closest('[role="tabpanel"]')).toBe(panel);
  });

  it("桌面订单切回时复用面板并更新同一订单的成本", async () => {
    const order = { ...orders[0], cost_amount: "123.45" };
    setupLedgerApi([order]);
    renderLight(<OrdersPage initialTab="ledger" />);
    const cell = await screen.findByText("¥123.45");
    const panel = cell.closest('[role="tabpanel"]');
    expect(panel).not.toBeNull();
    await ui.click(screen.getByRole("tab", { name: "库存中心" }));
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveAttribute("aria-hidden", "true");
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.listPage>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof ordersApi.listPage>>>(resolve => { finish = resolve; });
    vi.mocked(ordersApi.listPage).mockReturnValueOnce(pending);
    await ui.click(screen.getByRole("tab", { name: "订单台账" }));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledTimes(2));
    expect(cell).toBeVisible();
    expect(cell.closest("[inert]")).toBeNull();
    await act(async () => finish(pageResponse([{ ...order, cost_amount: "678.90" }]) as never));
    const updated = await screen.findByText("¥678.90");
    expect(updated.closest('[role="tabpanel"]')).toBe(panel);
    expect(updated).toBeVisible();
  });

  it("库存中心初始加载不触发订单台账请求", async () => {
    renderLight(<OrdersPage />);

    expect(await screen.findByRole("tab", { name: "库存中心" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      expect(vi.mocked(ordersApi.listPage)).not.toHaveBeenCalled();
      expect(vi.mocked(ordersApi.ledgerSummary)).not.toHaveBeenCalled();
      expect(vi.mocked(orderTypesApi.list)).not.toHaveBeenCalled();
      expect(installmentListFixture).not.toHaveBeenCalled();
      expect(vi.mocked(installmentsApi.totals)).not.toHaveBeenCalled();
    });
  });

  it("类型 Segmented 计数与「订单总量」同口径：关键词筛选后同步收窄", async () => {
    await openLedger();
    expect(screen.getByText("订单总量").closest(".ui-stat")).toHaveTextContent("2");
    // 带位数的精确正则：页面还有「全部业务 / 全部库存状态」等 Segmented，/全部/ 会命中多个。
    // antd Segmented 的 radio 文本在兄弟节点，元素自身 textContent 为空；计数体现在可访问名。
    expect(screen.getByRole("radio", { name: "全部 2" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "回收 1" })).toBeInTheDocument();

    let finishSummary!: () => void;
    vi.mocked(ordersApi.ledgerSummary).mockImplementationOnce(() => new Promise(resolve => {
      finishSummary = () => resolve(orderLedgerSummary({ total_count: 1, type_total: 1, type_counts: { TH: 1 } }));
    }));
    // 逐字输入应等防抖结束再更新统计，整段粘贴另有立即查询用例。
    const search = screen.getByLabelText("搜索订单");
    for (const char of "TH-2026") fireEvent.change(search, { target: { value: (search as HTMLInputElement).value + char } });
    expect(screen.queryByText("统计更新中")).toBeNull();
    expect(await screen.findByText("统计更新中")).toBeVisible();
    expect(screen.getByText("订单总量").closest(".ui-stat")).toHaveTextContent("2");
    await act(async () => finishSummary());
    expect(screen.queryByText("统计更新中")).toBeNull();
    await waitFor(() => expect(screen.getByText("订单总量").closest(".ui-stat")).toHaveTextContent("1"));
    // 旧实现用原始 orders 计数，关键词筛选后仍显示「全部 2」，与订单总量 1 自相矛盾。
    expect(screen.getByRole("radio", { name: "全部 1" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "回收 0" })).toBeInTheDocument();
  });

  it("订单台账导出忽略切换账号前的响应，空文件提示失败并允许重试", async () => {
    const { result } = renderHook(() => useLedgerExport({}, true));
    await verifyFileExport(() => result.current.exportLedger("full"), response => {
      vi.mocked(ordersApi.exportCsv).mockReturnValueOnce(response);
    });
    expect(result.current.ledgerExporting).toBe(false);
  });

  it("订单导出进行中阻止其他格式重复请求，结束后可再次导出", async () => {
    let finishExport!: (blob: Blob) => void;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ledger");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.mocked(ordersApi.exportCsv).mockReturnValue(new Promise((resolve) => { finishExport = resolve; }));
    vi.mocked(ordersApi.exportXlsx).mockResolvedValue(new Blob(["xlsx"]));
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: false });
      return <><button onClick={() => { void ledger.exportLedger("full"); void ledger.exportLedgerXlsx("full"); }}>同时导出</button>
        <button onClick={() => void ledger.exportLedgerXlsx("full")}>导出工作簿</button>
        <span>{ledger.ledgerExporting ? "导出中" : "空闲"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await waitFor(() => expect(ordersApi.ledgerSummary).toHaveBeenCalled());
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "同时导出" }));
    expect(ordersApi.exportCsv).toHaveBeenCalledTimes(1);
    expect(ordersApi.exportXlsx).not.toHaveBeenCalled();
    expect(screen.getByText("导出中")).toBeVisible();
    await act(async () => { finishExport(new Blob(["csv"])); });
    expect(screen.getByText("空闲")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "导出工作簿" }));
    await waitFor(() => expect(ordersApi.exportXlsx).toHaveBeenCalledTimes(1));
    await screen.findByText("空闲");
  });

  it("导出与当前视图同口径：我的订单视图导出 CSV/XLSX 均带 mine=true", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ledger");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.mocked(ordersApi.exportCsv).mockResolvedValue(new Blob(["csv"]));
    vi.mocked(ordersApi.exportXlsx).mockResolvedValue(new Blob(["xlsx"]));

    renderLight(<OrdersPage initialTab="ledger" initialMine initialLedgerFilters={{ status: "IN_PROGRESS", tradeDateFrom: "2026-11-01", tradeDateTo: "2026-11-16" }} />);
    await screen.findAllByText("HS-2026-0001");

    await ui.click(screen.getByRole("button", { name: /导出/ }));
    // antd Dropdown 会同时保留上一份隐藏菜单，同文案出现多次；取最新一份直接触发。
    const csvItem = await screen.findAllByText("完整 CSV");
    fireEvent.click(csvItem[csvItem.length - 1]);
    await waitFor(() => expect(vi.mocked(ordersApi.exportCsv)).toHaveBeenCalledWith(
      expect.objectContaining({ mine: true, status: "IN_PROGRESS", trade_date_from: "2026-11-01", trade_date_to: "2026-11-16", sort_desc: true }),
    ));
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    const visibleItem = await screen.findAllByText("可见列 CSV");
    fireEvent.click(visibleItem[visibleItem.length - 1]);
    await waitFor(() => expect(vi.mocked(ordersApi.exportCsv)).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true, mode: "visible" })));

    await ui.click(screen.getByRole("button", { name: /导出/ }));
    const readableItem = await screen.findAllByText("明细 Excel");
    fireEvent.click(readableItem[readableItem.length - 1]);
    await waitFor(() => expect(vi.mocked(ordersApi.exportXlsx)).toHaveBeenLastCalledWith(expect.objectContaining({ mine: true, mode: "readable" })));

    await ui.click(screen.getByRole("button", { name: "最旧在前" }));
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    const xlsxItem = await screen.findAllByText("完整 Excel");
    fireEvent.click(xlsxItem[xlsxItem.length - 1]);
    await waitFor(() => expect(vi.mocked(ordersApi.exportXlsx)).toHaveBeenCalledWith(
      expect.objectContaining({ mine: true, status: "IN_PROGRESS", trade_date_from: "2026-11-01", trade_date_to: "2026-11-16", sort_desc: false }),
    ));
  });

  // 原 5 条用例（无流程提示 / 日期区间位置 / 订单编号与状态 / 责任时间列 / 默认视图核心列）
  // 都只用默认夹具 + openLedger 一次进入台账，全是只读断言，合并为一次挂载。
  it("订单台账默认视图：筛选区、识别列与行内业务数据", async () => {
    await openLedger();

    // 筛选栏不展示流程提示文字
    expect(screen.queryByText("状态由对应业务流程更新，点击订单后继续处理付款、入库、售出或回款")).toBeNull();

    // 搜索框右侧紧跟订单日期区间筛选
    const search = screen.getByRole("searchbox", { name: "搜索订单" });
    const startDate = screen.getAllByLabelText("订单日期区间")[0];
    expect(search.compareDocumentPosition(startDate) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 订单编号与库存状态按行渲染
    expect(screen.getAllByText("HS-2026-0001").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("TH-2026-0002").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("库存状态").length).toBeGreaterThanOrEqual(1);

    // 入库 / 售卖 / 运营责任时间列，且行内取数正确
    for (const label of ["入库操作人", "入库时间", "出库时间", "售卖操作人", "运营操作人", "售卖时间", "业务模式", "业务类型"]) {
      expect(screen.getByRole("columnheader", { name: label })).toBeInTheDocument();
    }
    const dutyRow = screen.getAllByRole("row").find((item) => within(item).queryByText("HS-2026-0001") !== null)!;
    expect(within(dutyRow).getByText("入库员")).toBeInTheDocument();
    expect(within(dutyRow).getByText("2026-10-01 09:30")).toBeInTheDocument();
    expect(within(dutyRow).getByText("售卖员")).toBeInTheDocument();
    expect(within(dutyRow).getByText("运营员")).toBeInTheDocument();
    expect(within(dutyRow).getAllByText("2026-10-17 16:45")).toHaveLength(2);
    expect(within(dutyRow).getByText("16天7小时15分")).toBeInTheDocument();
    expect(within(dutyRow).getByText("自营")).toBeInTheDocument();
    expect(within(dutyRow).getByText("回收")).toBeInTheDocument();

    // 默认视图下的核心识别列与取值（完整列清单属配置能力，不在前端锁死）
    const headers = screen.getAllByRole("columnheader").map((header) => header.textContent?.trim()).filter(Boolean);
    expect(headers.slice(0, 10)).toEqual([
      "订单号", "客户", "游戏/产品类型", "入库时间", "成本", "售出金额", "利润", "订单状态", "分润状态", "操作",
    ]);
    expect(headers).toContain("库存状态");
    expect(screen.queryByRole("columnheader", { name: "日期" })).toBeNull();
    expect(document.querySelector(".orders-ledger .ant-table-content > table")).toHaveStyle({ tableLayout: "fixed" });
    const ledgerColumnWidths = Array.from(document.querySelectorAll(".orders-ledger .ant-table-content > table col")).map((column) => column.getAttribute("style"));
    expect(ledgerColumnWidths).toContain("width: var(--col-w-80);");
    expect(ledgerColumnWidths).toContain("width: var(--col-w-70);");
    for (const value of ["原神", "seller-001", "¥1,234.00", "在库"]) {
      expect(screen.getAllByText(value).length).toBeGreaterThan(0);
    }
    const waitingCostRow = screen.getAllByRole("row").find((item) => within(item).queryByText("HS-2026-0001") !== null)!;
    expect(within(waitingCostRow).getByText("¥100.00")).toBeInTheDocument();
  });

  it("未关联库存的已完成历史订单仍展示业务模式、业务类型和利润", async () => {
    setupLedgerApi([{ ...orders[1], account_id: null, account_status: null, status: "COMPLETED", profit_base: "50.00", business_operator: "历史入库员", business_mode: "DISTRIBUTION", business_type: "PICKUP", account_business_mode: null }]);
    renderLight(<OrdersPage initialTab="ledger" />, { user: "admin" });
    await screen.findByText("TH-2026-0002");
    const row = screen.getAllByRole("row").find((item) => within(item).queryByText("TH-2026-0002") !== null)!;
    expect(within(row).getByText("分销")).toBeInTheDocument();
    expect(within(row).getByText("提号")).toBeInTheDocument();
    expect(within(row).getByText("历史入库员")).toBeInTheDocument();
    expect(within(row).getByText("¥50.00")).toBeInTheDocument();
  });

  it("已结束代挂的利润在台账显示，仍在库的订单不提前显示利润", async () => {
    setupLedgerApi([
      { ...orders[1], id: 31, order_no: "DG-2026-0031", order_type: "DG", status: "CANCELLED",
        account_status: "VOID", profit_base: "80.00", system_offsale_profit_date: "2026-12-03", consignment_profit_recognition_date: "2026-12-03" },
      { ...orders[1], id: 32, order_no: "DG-2026-0032", order_type: "DG", status: "ACTIVE",
        account_status: "WAITING", profit_base: "30.00", system_offsale_profit_date: null, consignment_profit_recognition_date: null },
      { ...orders[1], id: 33, order_no: "DG-2026-0033", order_type: "DG", status: "COMPLETED",
        account_status: "SOLD", profit_base: "60.00", consignment_profit_recognition_date: null },
      { ...orders[1], id: 34, order_no: "DG-2026-0034", order_type: "DG", status: "COMPLETED",
        account_status: "SOLD", profit_base: "50.00", consignment_profit_recognition_date: "2026-12-01" },
    ]);
    renderLight(<OrdersPage initialTab="ledger" />, { user: "admin" });
    await screen.findByText("DG-2026-0031");
    const rows = screen.getAllByRole("row");
    const ended = rows.find((row) => within(row).queryByText("DG-2026-0031") !== null)!;
    const waiting = rows.find((row) => within(row).queryByText("DG-2026-0032") !== null)!;
    const inconsistent = rows.find((row) => within(row).queryByText("DG-2026-0033") !== null)!;
    const sold = rows.find((row) => within(row).queryByText("DG-2026-0034") !== null)!;
    expect(within(ended).getByText("¥80.00")).toBeInTheDocument();
    expect(within(waiting).queryByText("¥30.00")).toBeNull();
    expect(within(inconsistent).queryByText("¥60.00")).toBeNull();
    expect(within(sold).getByText("¥50.00")).toBeInTheDocument();
  });

  it("订单台账顶部展示当前筛选结果的订单统计卡", async () => {
    setupLedgerApi([
      ...orders,
      { id: 3, order_no: "DG-2026-0003", order_type: "DG", trade_date: "2026-10-03", status: "CANCELLED" },
    ]);

    await openLedger();

    const expectedStats = [
      ["订单总量", "3"],
      ["进行中", "1"],
      ["已完成", "1"],
      ["已取消", "1"],
    ];
    const ledger = screen.getByRole("tabpanel", { name: "订单台账" });
    const heading = within(ledger).getByRole("heading", { name: "订单列表" });
    expect(heading.closest(".ant-card-head")).toHaveTextContent(/共\s*3\s*条/);
    expect(within(ledger).getByText("订单总量").compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const [label, value] of expectedStats) {
      const card = within(ledger).getByText(label, { selector: ".ui-stat__label" }).closest(".ui-stat") as HTMLElement | null;
      expect(card).not.toBeNull();
      expect(within(card!).getByText(value)).toBeInTheDocument();
    }
  });

  it.each([false, true])("订单统计在手机模式 %s 下原地筛选状态", async (mobile) => {
    if (mobile) {
      const media = window.matchMedia("(max-width: 640px)");
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
      }));
    }
    renderLight(<MemoryRouter initialEntries={["/business/ledger"]}><OrdersPage initialTab="ledger" /></MemoryRouter>);
    await screen.findByText("进行中", { selector: ".ui-stat__label" });
    for (const [label, status] of [["进行中", "IN_PROGRESS"], ["已完成", "COMPLETED"], ["已取消", "CANCELLED"]]) {
      const stat = (await screen.findByText(label, { selector: ".ui-stat__label" })).closest(".ui-stat") as HTMLElement;
      await waitFor(() => expect(stat).toHaveAttribute("role", "button"));
      await ui.click(stat);
      await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ status, offset: 0 }), expect.any(AbortSignal)));
    }
    expect(screen.queryByRole("button", { name: /订单总量/ })).toBeNull();
    await ui.click(screen.getByLabelText("清除订单状态筛选"));
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.not.objectContaining({ status: "CANCELLED" }), expect.any(AbortSignal)));
  });

  it("订单分类统计异常时仍可查看订单并重试统计", async () => {
    vi.mocked(ordersApi.ledgerSummary)
      .mockResolvedValueOnce(orderLedgerSummary({ type_counts: { HS: -1 } }))
      .mockResolvedValueOnce(orderLedgerSummary({ type_total: 2, type_counts: { HS: 2 } }));
    renderLight(<OrdersPage initialTab="ledger" />);
    expect(await screen.findByText(/订单统计数据不完整/)).toBeVisible();
    expect(await screen.findByText("HS-2026-0001")).toBeVisible();
    const calls = vi.mocked(ordersApi.listPage).mock.calls.length;
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("全部 2")).toBeVisible();
    expect(ordersApi.listPage).toHaveBeenCalledTimes(calls);
  });

  it("订单统计直接展示后端卡片数，缺失时不伪装成零", async () => {
    vi.mocked(ordersApi.ledgerSummary).mockResolvedValue({ total_count: 10, in_progress_count: 7, cancelled_count: 0, type_total: 27, status_counts: { ACTIVE: 99 }, type_counts: {}, game_types: [] } as never);
    renderLight(<OrdersPage initialTab="ledger" />);
    const inProgress = (await screen.findByText("进行中", { selector: ".ui-stat__label" })).closest(".ui-stat") as HTMLElement;
    await waitFor(() => expect(inProgress).toHaveTextContent("7"));
    expect(screen.getByText("已完成", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("不可用");
    expect(screen.getByText("已取消", { selector: ".ui-stat__label" }).closest(".ui-stat")).toHaveTextContent("0");
    expect(screen.getByText("全部 27")).toBeInTheDocument();
  });

  it("FE-253：订单统计加载未完成时统计卡不显示可信的零", async () => {
    vi.mocked(ordersApi.ledgerSummary).mockImplementation(() => new Promise(() => undefined));
    renderLight(<OrdersPage initialTab="ledger" />);
    const ledger = await screen.findByRole("tabpanel", { name: "订单台账" });
    const card = within(ledger).getByText("订单总量").closest(".ui-stat") as HTMLElement;
    expect(within(card).getByText("—")).toBeInTheDocument();
    expect(within(card).queryByText("0")).toBeNull();
  });

  it("FE-257：台账有独立「订单状态」列，状态列仍只承载库存状态", async () => {
    setupLedgerApi([{
      ...orders[0],
      status: "INSTALLMENT",
      installment_status: "SETTLED",
      order_no: "HS-2026-INSTALLMENT-SETTLED",
    }]);
    renderLight(<OrdersPage initialTab="ledger" />);
    await screen.findAllByText("HS-2026-INSTALLMENT-SETTLED");

    const row = screen.getAllByRole("row").find((item) => within(item).queryByText("HS-2026-INSTALLMENT-SETTLED") !== null)!;
    // 库存状态列 = account_status（在库/已售/失效），不被订单状态串占
    expect(within(row).getByText("在库")).toBeInTheDocument();
    // 订单状态自成一列（H5 卡片下线后台账是唯一展示位）；合约结清状态仍由「分期与回款」页签承载
    expect(screen.getByRole("columnheader", { name: "订单状态" })).toBeInTheDocument();
    expect(within(row).getByText("分期中")).toBeInTheDocument();
    expect(within(row).queryByText("合约：已结清")).toBeNull();
  });

  it("订单搜索包含订单备注，支持按批次标记筛选", async () => {
    setupLedgerApi([
      ...orders,
      {
        id: 3,
        order_no: "DG-2026-0003",
        order_type: "DG",
        business_type: "CONSIGNMENT",
        trade_date: "2026-10-03",
        status: "ACTIVE",
        note: "[批量验收] DG 分期出售",
      },
    ]);

    await openLedger();
    await ui.type(screen.getByLabelText("搜索订单"), "批量验收");

    expect((await screen.findAllByText("DG-2026-0003")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText("HS-2026-0001")).toBeNull());
  });

  it("订单台账提供游戏类型下拉筛选", async () => {
    setupLedgerApi([
      ...orders,
      {
        id: 3,
        order_no: "DG-2026-0003",
        order_type: "DG",
        trade_date: "2026-10-03",
        status: "ACTIVE",
        account_game_type: "王者荣耀",
        account_game_account: "seller-003",
      },
    ]);

    await openLedger();
    const gameTypeFilter = screen.getByRole("combobox", { name: "游戏类型筛选" });
    await ui.click(gameTypeFilter);
    const gameTypeOption = (await screen.findAllByText("王者荣耀")).find((element) => element.classList.contains("ant-select-item-option-content"));
    expect(gameTypeOption).toBeDefined();
    await ui.click(gameTypeOption!);

    const ledger = screen.getByRole("tabpanel", { name: "订单台账" });
    await waitFor(() => expect(within(ledger).queryByText("HS-2026-0001")).toBeNull());
    expect(within(ledger).getAllByText("DG-2026-0003").length).toBeGreaterThan(0);
  });

  it("订单台账提供库存状态下拉筛选", async () => {
    setupLedgerApi([
      { ...orders[0], account_status: "WAITING" },
      { ...orders[1], id: 3, order_no: "TH-2026-0003", account_status: "SOLD" },
    ]);

    await openLedger();
    const inventoryStatusFilter = screen.getByRole("combobox", { name: "库存状态筛选" });
    await ui.click(inventoryStatusFilter);
    await ui.click(screen.getByText("已售", { selector: ".ant-select-item-option-content" }));

    const ledger = screen.getByRole("tabpanel", { name: "订单台账" });
    await waitFor(() => expect(within(ledger).queryByText("HS-2026-0001")).toBeNull());
    expect(within(ledger).getAllByText("TH-2026-0003").length).toBeGreaterThan(0);
  });

  it("订单台账深链按状态和日期加载", async () => {
    renderLight(
      <OrdersPage
        initialTab="ledger"
        initialLedgerFilters={{ status: "COMPLETED", tradeDateFrom: "2026-11-01", tradeDateTo: "2026-11-16" }}
      />,
    );

    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenCalledWith(
      expect.objectContaining({ status: "COMPLETED", trade_date_from: "2026-11-01", trade_date_to: "2026-11-16" }), expect.any(AbortSignal),
    ));
    expect(await screen.findByText("订单状态：已完成")).toBeInTheDocument();
    await ui.click(screen.getByLabelText("清除订单状态筛选"));
    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ status: "COMPLETED" }), expect.any(AbortSignal),
    ));
  });

  it("分润订单深链自动搜索订单并在切换目标时更新", async () => {
    setupLedgerApi();
    const view = renderLight(<OrdersPage initialTab="ledger" initialLedgerFilters={{ keyword: "TH-2026-0002" }} />);
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "TH-2026-0002", offset: 0 }), expect.any(AbortSignal)));
    expect(screen.getByPlaceholderText(/搜索订单/)).toHaveValue("TH-2026-0002");
    view.rerender(<OrdersPage initialTab="ledger" initialLedgerFilters={{ keyword: "HS-2026-0001" }} />);
    await waitFor(() => expect(ordersApi.listPage).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "HS-2026-0001", offset: 0 }), expect.any(AbortSignal)));
    expect(screen.getByPlaceholderText(/搜索订单/)).toHaveValue("HS-2026-0001");
  });

  it("我的订单深链展示当前入库和售出操作人", async () => {
    renderLight(<OrdersPage initialTab="ledger" initialMine />, { user: "admin" });

    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenLastCalledWith(
      expect.objectContaining({ mine: true }), expect.any(AbortSignal),
    ));
    for (const label of ["入库负责人筛选", "售出操作人筛选"]) {
      const filter = screen.getByRole("combobox", { name: label });
      await ui.click(filter);
      await waitFor(() => {
        const listboxes = screen.getAllByRole("listbox");
        expect(within(listboxes[listboxes.length - 1]).getByRole("option", { name: "管理员" })).toHaveAttribute("aria-selected", "true");
      });
      await ui.click(filter);
    }
    expect(ordersApi.listPage).toHaveBeenCalledTimes(1);
    expect(ordersApi.ledgerSummary).toHaveBeenCalledTimes(1);
  });

  it("员工资料变更后刷新我的订单操作人", async () => {
    function Probe() {
      const ledger = useLedgerList({ active: true, initialMine: true });
      return <span>{ledger.myOperator?.display_name ?? "未加载"}</span>;
    }
    renderLight(<Probe />, { user: "admin" });
    await screen.findByText("管理员");
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 1, username: "admin", display_name: "新名称", is_active: true },
    ]);
    act(() => notifyReferenceDataChanged("employees"));
    expect(await screen.findByText("新名称")).toBeVisible();
  });

  it("订单台账可按已停用的入库和售出操作人筛选", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([
      { id: 2, username: "former", display_name: "历史员工", is_active: false },
    ]);
    await openLedger();

    const inventoryOperatorFilter = screen.getByRole("combobox", { name: "入库负责人筛选" });
    await ui.click(inventoryOperatorFilter);
    await ui.click(screen.getByText("历史员工", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenLastCalledWith(
      expect.objectContaining({ inventory_operator_ids: [2] }), expect.any(AbortSignal),
    ));

    const saleOperatorFilter = screen.getByRole("combobox", { name: "售出操作人筛选" });
    await ui.click(saleOperatorFilter);
    const saleOperatorOptions = screen.getAllByText("历史员工", { selector: ".ant-select-item-option-content" });
    const saleOperatorOption = saleOperatorOptions[saleOperatorOptions.length - 1];
    expect(saleOperatorOption).toBeDefined();
    await ui.click(saleOperatorOption!);
    await waitFor(() => expect(vi.mocked(ordersApi.listPage)).toHaveBeenLastCalledWith(
      expect.objectContaining({ inventory_operator_ids: [2], sale_operator_ids: [2] }), expect.any(AbortSignal),
    ));
  });

  it.each([false, true])("订单操作菜单用独立图标区分返点、资金收支和取消售出，手机模式 %s", async (mobile) => {
    const row = { ...orders[0], status: "COMPLETED", account_id: 99, account_status: "SOLD" };
    const context = {
      ledgerDetails: {}, loadLedgerDetail: vi.fn(), openCancelTransaction: vi.fn(),
    } as unknown as LedgerActionContext;
    renderLight(renderLedgerRowActions(row, context, () => true, mobile)!, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: mobile ? "操作" : "更多" }));
    const menu = within(await screen.findByRole("menu"));
    for (const [name, icon] of [["返点", "percentage"], ["资金收支", "transaction"], ["取消售出", "rollback"]] as const) {
      const item = menu.getByRole("menuitem", { name });
      expect(Array.from(item.querySelectorAll("svg"), svg => svg.dataset.icon)).toEqual([icon]);
    }
    await ui.click(menu.getByRole("menuitem", { name: "取消售出" }));
    expect(context.openCancelTransaction).toHaveBeenCalledWith(row);
  });

  it.each([
    { mobile: false, accountId: null }, { mobile: true, accountId: null },
    { mobile: false, accountId: 99 }, { mobile: true, accountId: 99 },
  ])("退出库存或未绑定账号时不显示运营入口，手机模式 $mobile，账号 $accountId", async ({ mobile, accountId }) => {
    const row = { ...orders[0], account_id: accountId, account_status: accountId ? "VOID" : null,
      status: accountId ? "CANCELLED" : "COMPLETED" };
    const context = { ledgerDetails: {}, loadLedgerDetail: vi.fn() } as unknown as LedgerActionContext;
    renderLight(renderLedgerRowActions(row, context, () => true, mobile)!, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: mobile ? "操作" : "更多" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: /运营|寄售（上架）|作图|描述/ })).toBeNull();
    if (!accountId) {
      const refund = menu.getByRole("menuitem", { name: "登记退款" });
      expect(refund).toBeEnabled();
      expect(refund.querySelector("svg")).toHaveAttribute("data-icon", "rollback");
    }
  });

  it.each([false, true])("已取消但仍在库的代挂仅保留运营下架动作，手机模式 %s", async (mobile) => {
    const row = { ...orders[0], order_type: "DG", business_type: "CONSIGNMENT", account_id: 99, status: "CANCELLED" };
    const context = { ledgerDetails: {}, loadLedgerDetail: vi.fn(), openOrderOffsale: vi.fn() } as unknown as LedgerActionContext;
    renderLight(renderLedgerRowActions(row, context, () => true, mobile)!, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: mobile ? "操作" : "更多" }));
    if (!mobile) await ui.click(await screen.findByRole("menuitem", { name: "运营" }));
    const offsale = await screen.findByRole("menuitem", { name: "下架" });
    expect(offsale.querySelector("svg")).toHaveAttribute("data-icon", "stop");
    expect(screen.queryByRole("menuitem", { name: /寄售（上架）|作图|描述/ })).toBeNull();
    await ui.click(offsale);
    expect(context.openOrderOffsale).toHaveBeenCalledWith(row);
  });

  it("未绑定库存的历史售出只退实付金额，不允许零元回库", async () => {
    const order: Order = { ...orders[0], status: "COMPLETED", account_id: null, account_status: null,
      account_game_account: null, account_snapshot: { game_account: "退款前核对历史账号" }, events: [
      { id: 7, event_no: "BUY7", event_type: "BUY", amount: "30.00", is_posted: true, pool_id: 1, cancellable_amount: "30.00", order_id: 1, occurred_on: "2026-10-19" },
      { id: 8, event_no: "SELL8", event_type: "SELL", amount: "60.00", is_posted: true, pool_id: 1, cancellable_amount: "60.00", order_id: 1, occurred_on: "2026-10-20" },
    ] };
    setupLedgerApi([order]);
    vi.mocked(ordersApi.get).mockResolvedValue(order);
    vi.mocked(ordersApi.postEvent).mockResolvedValue({ event: { amount: "10" } } as never);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "AAA", name: "资金账户A", status: "ACTIVE" }] as never);
    await openLedger("admin");
    const menu = await openMore(screen.getByText(order.order_no).closest("tr")!);
    await ui.click(menu.getByRole("menuitem", { name: "登记退款" }));
    const modal = within(await screen.findByRole("dialog"));
    expect(modal.getByLabelText("账号操作摘要")).toHaveTextContent("退款前核对历史账号");
    expect(modal.queryByText(/回到库存|回库/)).toBeNull();
    const input = modal.getByLabelText("退款金额");
    const confirm = modal.getByRole("button", { name: "确认退款" });
    await ui.type(modal.getByLabelText("取消原因"), "客户退款");
    await ui.clear(input);
    await ui.type(input, "0");
    await ui.click(confirm);
    expect(await modal.findByText("请输入大于 0 的退款金额")).toBeVisible();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
    await ui.clear(input);
    await ui.type(input, "10");
    await ui.click(confirm);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(1, expect.objectContaining({
      event_type: "CANCEL", finalize_sale_cancel: false, offset_event_id: 8, amount: "10", pool_id: 1,
    }), expect.any(String)));
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
  });

  it("操作列提供统一编辑、分润配置、资金收支、取消入口", async () => {
    setupLedgerApi([{ ...orders[0], account_id: 99 }, { ...orders[1], profit_allocation_allowed: true }]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 99, source_order_id: 1, inventory_type: "RECOVERY", status: "WAITING" },
      orders: [{ order_id: 1, active_consignments: [], events: [] }],
    } as never);
    await openLedger("admin");

    const firstRow = screen.getByText("HS-2026-0001").closest("tr")!;
    const secondRow = screen.getByText("TH-2026-0002").closest("tr")!;
    expect(within(firstRow).getByRole("button", { name: "售出" })).toBeEnabled();
    expect(within(secondRow).getByRole("button", { name: "分润配置" })).toBeEnabled();
    const menu = await openMore(firstRow);
    for (const label of ["运营", "返点", "资金收支", "分润配置", "编辑", "取消入库"]) {
      expect(menu.getByRole("menuitem", { name: label })).toBeInTheDocument();
    }
    expect(menu.queryByRole("menuitem", { name: "售出" })).toBeNull();
    expect(menu.queryByRole("menuitem", { name: "删除" })).toBeNull();
    expect(menu.getByText("编辑").compareDocumentPosition(menu.getByText("取消入库")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
    await ui.click(menu.getByRole("menuitem", { name: "运营" }));
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { imagePreviews: true, fresh: true });
    for (const label of ["寄售（上架）", "描述", "作图"]) {
      expect(await screen.findByRole("menuitem", { name: label })).toBeInTheDocument();
    }
    expect(screen.queryByRole("menuitem", { name: "下架" })).toBeNull();
    expect(firstRow.querySelector(".ant-table-row-expand-icon")).toHaveAttribute("aria-expanded", "false");
  });

  it("待售代挂订单的操作入口显示下架而不是取消", async () => {
    setupLedgerApi([
      ...orders,
      {
        id: 3,
        order_no: "DG-2026-0003",
        order_type: "DG",
        business_type: "CONSIGNMENT",
        trade_date: "2026-10-03",
        status: "ACTIVE",
        account_id: 9,
        account_status: "WAITING",
      },
    ]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 9, source_order_id: 3, source_order_no: "DG-2026-0003", inventory_type: "CONSIGNMENT", status: "WAITING", cost_amount: "0.00" },
      orders: [{
        order_id: 3,
        order_no: "DG-2026-0003",
        order_type: "DG",
        trade_date: "2026-10-03",
        status: "ACTIVE",
        active_consignments: [{ event_id: 301, platform: "寄售平台A", price: null, listed_at: "2026-10-03T10:00:00" }],
        events: [{
          id: 301,
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          form_extra: { consignment_platforms: ["寄售平台A"], listed_at: "2026-10-03T10:00" },
        }],
      }],
    } as never);
    await openLedger("admin");

    const row = screen.getAllByText("DG-2026-0003").find((element) => element.closest("tr"))?.closest("tr");
    expect(row).not.toBeNull();
    const menu = await openMore(row!);
    expect(menu.queryByRole("menuitem", { name: /取消|终止分期/ })).toBeNull();
    await ui.click(menu.getByRole("menuitem", { name: "运营" }));
    await ui.click(await screen.findByRole("menuitem", { name: "下架" }));
    const offsale = await screen.findByRole("dialog", { name: "下架 · DG-2026-0003" });
    expect(await within(offsale).findByText("寄售平台A")).toBeVisible();
  });

  it("运营下拉在详情缓存过期后仍反映最新寄售记录", async () => {
    const account = { id: 1, source_order_id: 1, source_order_no: "HS-2026-0001", inventory_type: "RECOVERY", status: "WAITING", cost_amount: "100.00" };
    const baseOrder = { order_id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE" };
    const stale = { account, orders: [{ ...baseOrder, events: [], active_consignments: [] }] };
    const fresh = {
      account,
      orders: [{
        ...baseOrder,
        active_consignments: [{ event_id: 29, platform: "千寻", price: null, listed_at: "2026-11-19T21:25:00" }],
        events: [{ id: 29, event_type: "OPERATE", operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-11-19T21:25" } }],
      }],
    };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(stale as never);
    setupLedgerApi([{ ...orders[0], account_id: 1 }]);
    await openLedger("admin");

    // 先展开行，让台账缓存一份「无寄售」的旧详情。
    const row = screen.getAllByText("HS-2026-0001").find((e) => e.closest("tr"))?.closest("tr");
    fireEvent.click(row!.querySelector(".ant-table-row-expand-icon") as Element);
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { imagePreviews: true }));

    // 随后在别处登记了寄售；回到台账点开运营下拉应拿到最新详情并显示下架。
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(fresh as never);
    const refreshedRow = screen.getAllByText("HS-2026-0001").find((e) => e.closest("tr"))?.closest("tr");
    await openOperations(refreshedRow!);
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "下架" })).toBeInTheDocument());
  });

  it("平台下架后已展开的订单台账详情显示新的下架记录", async () => {
    const account = { id: 1, source_order_id: 1, source_order_no: "HS-2026-0001", inventory_type: "RECOVERY", status: "WAITING", cost_amount: "100.00" };
    const listing = { id: 29, event_type: "OPERATE", operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-11-01T10:00" } };
    const order = { order_id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE" };
    const before = { account, orders: [{ ...order, active_consignments: [{ event_id: 29, platform: "千寻", price: null, listed_at: "2026-11-01T10:00:00" }], events: [listing] }] };
    const after = { account, orders: [{ ...order, active_consignments: [], events: [listing, {
      id: 30, event_type: "OPERATE", operation_type: "UNLIST", reason: "平台停售", form_extra: { consignment_event_id: 29, consignment_platforms: ["千寻"], platform_unlist_scope: "PLATFORM" },
    }] }] };
    let unlisted = false;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async () => (unlisted ? after : before) as never);
    vi.mocked(ordersApi.postEvent).mockImplementationOnce(async () => { unlisted = true; return {} as never; });
    setupLedgerApi([{ ...orders[0], account_id: 1 }]);
    await openLedger("admin");

    const row = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    await waitFor(() => expect(document.querySelector(".order-detail__section--operation")).toHaveTextContent("千寻"));
    await openOperations(row);
    await ui.click(await screen.findByRole("menuitem", { name: "下架" }));
    await ui.click(await screen.findByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));

    await waitFor(() => expect(document.querySelector(".order-detail__section--operation")).toHaveTextContent("千寻 / 下架原因：平台停售"));
  });

  it("代挂从本系统出库后已展开的订单台账详情显示出库记录", async () => {
    const account = { id: 9, source_order_id: 3, source_order_no: "DG-2026-0003", inventory_type: "CONSIGNMENT", status: "WAITING", created_at: "2026-10-03T10:00:00" };
    const order = { order_id: 3, order_no: "DG-2026-0003", order_type: "DG", trade_date: "2026-10-03", status: "ACTIVE", active_consignments: [] };
    const before = { account, orders: [{ ...order, events: [] }] };
    const after = { account: { ...account, status: "VOID" }, orders: [{ ...order, status: "CANCELLED", events: [{
      id: 31, event_type: "OPERATE", operation_type: "UNLIST", reason: "代挂结束", form_extra: { platform_unlist_scope: "SYSTEM" },
    }] }] };
    let unlisted = false;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async () => (unlisted ? after : before) as never);
    vi.mocked(ordersApi.inventoryOffsale).mockImplementationOnce(async () => { unlisted = true; return { ok: true }; });
    setupLedgerApi([...orders, { id: 3, order_no: "DG-2026-0003", order_type: "DG", business_type: "CONSIGNMENT", trade_date: "2026-10-03", status: "ACTIVE", account_id: 9, account_status: "WAITING" }]);
    await openLedger("admin");

    const row = screen.getAllByText("DG-2026-0003").find((element) => element.closest("tr"))!.closest("tr")!;
    fireEvent.click(row.querySelector(".ant-table-row-expand-icon") as Element);
    await waitFor(() => expect(document.querySelector(".order-detail__section--operation")).toBeInTheDocument());
    await openOperations(row);
    await ui.click(await screen.findByRole("menuitem", { name: "下架" }));
    await ui.click(await screen.findByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/^本系统出库$/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "代挂结束");
    await ui.click(screen.getByRole("button", { name: "确认出库" }));

    await waitFor(() => expect(document.querySelector(".order-detail__section--operation")).toHaveTextContent("本系统 / 下架原因：代挂结束"));
  });

  it("已售代挂改走取消，不再引导到下架", async () => {
    const soldConsignment = {
      id: 4,
      order_no: "DG-2026-0004",
      order_type: "DG",
      trade_date: "2026-10-04",
      status: "COMPLETED",
      account_id: 10,
      account_status: "SOLD",
    };
    setupLedgerApi([...orders, soldConsignment]);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 10, source_order_id: 4, inventory_type: "CONSIGNMENT", status: "SOLD" },
      orders: [{ order_id: 4, active_consignments: [], events: [] }],
    } as never);
    vi.mocked(ordersApi.get).mockResolvedValue({
      ...soldConsignment,
      events: [{ id: 401, order_id: 4, event_no: "EV-401", event_type: "SELL", amount: "500.00", is_posted: true, cancellable_amount: "500.00" }],
    } as never);
    // 打开取消弹窗前会并行拉资金账户与员工；未 mock 时 poolList 为 undefined，
    // openCancelTransaction 内部抛错被 catch 吞掉 → 弹窗不出现。
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" },
    ] as never);
    await openLedger("admin");

    const row = screen.getAllByText("DG-2026-0004").find((element) => element.closest("tr"))?.closest("tr");
    expect(row).not.toBeNull();
    const menu = await openMore(row!);
    await ui.click(menu.getByRole("menuitem", { name: "运营" }));
    expect(await screen.findByRole("menuitem", { name: "描述" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "下架" })).toBeNull();
    fireEvent.click(menu.getByRole("menuitem", { name: "取消售出" }));
    // 异步读取时先显示加载弹窗，等待目标订单表单挂载。
    const title = await screen.findByText("取消 · DG-2026-0004");
    const modal = title.closest<HTMLElement>('[role="dialog"]')!;
    expect(modal).toBeVisible();
    expect(within(modal).getByLabelText("退款金额")).toBeInTheDocument();
    expect(within(modal).getByLabelText("付款账户")).toBeInTheDocument();
    expect(within(modal).getByLabelText("取消原因")).toBeInTheDocument();
    expect(within(modal).queryByLabelText("售出流水")).toBeNull();
    expect(within(modal).queryByLabelText("退款操作人")).toBeNull();
  });

  it("无关的订单类型接口失败不应影响订单台账", async () => {
    let rejectTypes!: (reason: Error) => void;
    const typesRequest = new Promise<Awaited<ReturnType<typeof orderTypesApi.list>>>((_, reject) => { rejectTypes = reject; });
    void typesRequest.catch(() => {});
    vi.mocked(orderTypesApi.list).mockReturnValue(typesRequest);
    await openLedger();
    await act(async () => { rejectTypes(new Error("订单类型读取失败")); await Promise.resolve(); });
    expect(screen.queryByText(/订单类型读取失败/)).not.toBeInTheDocument();
    expect(screen.getAllByText("HS-2026-0001").length).toBeGreaterThan(0);
  });

  it("订单操作通过取消按钮进入取消并提交原因", async () => {
    vi.mocked(ordersApi.get).mockResolvedValue({ ...orders[0], events: [] });
    vi.mocked(ordersApi.cancel).mockResolvedValue({ ...orders[0], status: "CANCELLED" });
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" },
    ] as never);

    await openLedger("admin");
    const row = screen.getAllByText("HS-2026-0001").find((element) => element.closest("tr"))?.closest("tr");
    expect(row).not.toBeNull();
    fireEvent.click((await openMore(row!)).getByRole("menuitem", { name: "查看取消选项" }));

    expect(await screen.findByText("取消 · HS-2026-0001")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("取消原因"), { target: { value: "客户取消" } });
    fireEvent.click(screen.getByRole("button", { name: /确认取消/ }));

    await waitFor(() => expect(vi.mocked(ordersApi.cancel)).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ reason: "客户取消" }),
    ));
  });

});

it("订单台账常用列优先保留隐藏列设置，关闭后恢复原列序", async () => {
  updateListColumnScope({ code: "LEDGER", label: "订单台账", columns: [
    { key: "stock_no", label: "库存编号", sort_order: 0, is_visible: true, fixed: "left", locked: false },
    { key: "order_no", label: "订单号", sort_order: 1, is_visible: true, locked: false },
    { key: "cost_amount", label: "成本", sort_order: 2, is_visible: false, locked: false },
  ] });
  await openLedger("admin");
  const toggle = screen.getByRole("switch", { name: "常用列优先" });
  const headers = () => screen.getAllByRole("columnheader").map((cell) => cell.textContent).filter(Boolean);
  const original = headers();
  expect(original.slice(0, 2)).toEqual(["库存编号", "订单号"]);
  await ui.click(toggle);
  expect(headers().slice(0, 3)).toEqual(["订单号", "客户", "游戏/产品类型"]);
  expect(headers()).not.toContain("成本");
  expect(headers()).toContain("库存编号");
  await ui.click(toggle);
  expect(headers()).toEqual(original);
});

it("订单台账自定义模板只导出所选可见列并保留筛选", async () => {
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:ledger");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.mocked(ordersApi.exportCsv).mockResolvedValue(new Blob(["csv"]));
  updateListColumnScope({ code: "LEDGER", label: "订单台账", columns: [
    { key: "order_no", label: "订单号", sort_order: 1, is_visible: true, locked: false },
    { key: "stock_no", label: "库存编号", sort_order: 2, is_visible: true, locked: false },
    { key: "cost_amount", label: "成本", sort_order: 3, is_visible: false, locked: false },
  ] });
  renderLight(<OrdersPage initialTab="ledger" initialMine />, { user: "admin" });
  await screen.findAllByText("HS-2026-0001", {}, { timeout: 10_000 });
  await ui.click(screen.getByRole("button", { name: "导出" }));
  fireEvent.click(await screen.findByText("自定义导出模板（CSV）"));
  const drawer = within(await screen.findByRole("dialog"));
  expect(drawer.queryByRole("checkbox", { name: "成本" })).toBeNull();
  await ui.click(drawer.getByRole("button", { name: "上移库存编号" }));
  fireEvent.change(drawer.getByLabelText("库存编号导出列名"), { target: { value: "货\u200b号" } });
  await ui.click(drawer.getByRole("button", { name: /导出所选列/ }));
  expect(drawer.getByRole("alert")).toHaveTextContent("含不可显示字符");
  expect(ordersApi.exportCsv).not.toHaveBeenCalled();
  fireEvent.change(drawer.getByLabelText("库存编号导出列名"), { target: { value: "货号" } });
  await ui.click(drawer.getByRole("button", { name: /导出所选列/ }));
  await waitFor(() => expect(ordersApi.exportCsv).toHaveBeenCalledWith(expect.objectContaining({
    mine: true, mode: "visible", column_template: JSON.stringify([{ key: "stock_no", label: "货号" }, { key: "order_no", label: "订单号" }]),
  })));
});
