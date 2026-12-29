import { ui, inStockRow, activeStockDetail, renderInventory, openPanel as openPanelBase, mockH5Viewport } from "@fixtures/business/inventory/inventoryPanelDeepSetup";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { H5InventoryDetail } from "@h5/business/inventory/InventoryPanel/H5InventoryDetail";
import { HashRouter, MemoryRouter } from "react-router-dom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as session from "@/shared/state/session";
import { renderLight } from "@fixtures/shared/render";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { updateListColumnScope } from "@/shared/lib/lists/listColumns";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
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


const openPanel = (rows: Account[], user = "admin") => openPanelBase(rows, user, true);

describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("手机统计项可筛选在途成本", async () => {
    mockH5Viewport();
    await openPanel([inStockRow]);
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.getByText("当前筛选结果 · 超过 7 天")).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: /超30天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 30, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.queryByRole("button", { name: /在库账号/ })).toBeNull();
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await ui.click(await screen.findByRole("button", { name: /在途成本/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, nonzero_transit_cost: true, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.getByRole("button", { name: "清除在途成本筛选" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "在途成本明细" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "清除在途成本筛选" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.not.objectContaining({ nonzero_transit_cost: true }), expect.objectContaining({ signal: expect.any(AbortSignal) })));

  });
  function grantInventoryWithoutOrderRead(...permissions: string[]) {
    const useOriginal = session.useSession;
    const role = vi.spyOn(session, "useSession").mockImplementation(() => ({
      ...useOriginal(), can: (permission: string) => permission === "inventory.read" || permissions.includes(permission),
    }));
    onTestFinished(() => { role.mockRestore(); });
  }

  it.each([false, true])("仅库存查看权限时保留列表且不请求订单详情，手机模式 %s", async (mobile) => {
    if (mobile) mockH5Viewport();
    grantInventoryWithoutOrderRead();
    await openPanel([{ ...inStockRow, stock_no: "KU_00001", game_type: "王者荣耀" }]);
    const account = await screen.findByText(/acc-1/);
    expect(account).toBeVisible();
    if (mobile) {
      expect(screen.queryByRole("button", { name: /KU_00001.*HS-2026-0001/ })).toBeNull();
      expect(account.closest(".inventory-h5-row")?.querySelector(".h5-card-button__arrow")).toBeNull();
    } else {
      expect(account.closest("tr")?.querySelector(".ant-table-row-expand-icon")).toBeNull();
    }
    await ui.click(account);
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "库存详情" })).toBeNull();
  });

  it.each([false, true])("未授权订单查看时独立售出仍可用且不读取详情，手机模式 %s", async (mobile) => {
    if (mobile) mockH5Viewport();
    grantInventoryWithoutOrderRead("order.sale", "inventory.sale", "finance.order.event.post");
    await openPanel([inStockRow]);
    if (mobile) await ui.click(await screen.findByRole("button", { name: "操作" }));
    await ui.click(await screen.findByRole(mobile ? "menuitem" : "button", { name: "售出" }));
    expect(await screen.findByRole("dialog", { name: "售出回收账号" })).toBeVisible();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
  });

  it.each([false, true])("独立库存退款只查询本轮可退金额，手机模式 %s", async (mobile) => {
    if (mobile) mockH5Viewport();
    grantInventoryWithoutOrderRead("inventory.cancel", "order.event.post");
    await openPanel([inStockRow]);
    vi.mocked(poolsApi.list).mockResolvedValueOnce([{ id: 1, code: "POOL1", name: "授权账户", status: "ACTIVE" }]);
    vi.mocked(ordersApi.inventoryRefundOption).mockResolvedValue({ event_id: 34, amount: "70.00", portion: "PRINCIPAL" });
    if (mobile) await ui.click(await screen.findByRole("button", { name: "操作" }));
    await ui.click(await screen.findByRole(mobile ? "menuitem" : "button", { name: "取消" }));
    const dialog = within(await screen.findByRole("dialog", { name: /取消入库登记/ }));
    expect(dialog.getByLabelText("退回金额")).toHaveValue("70.00");
    expect(ordersApi.inventoryRefundOption).toHaveBeenCalledWith(21);
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
  });

  it.each([false, true])("未授权订单查看时保留描述，隐藏依赖详情的操作，手机模式 %s", async (mobile) => {
    if (mobile) mockH5Viewport();
    grantInventoryWithoutOrderRead("order.update", "order.event.post");
    await openPanel([inStockRow]);
    await ui.click(await screen.findByRole("button", { name: mobile ? "操作" : "运营" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: /作图|寄售|下架|编辑|返点|资金收支|取消/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(编辑|返点|资金收支|取消)$/ })).toBeNull();
    await ui.click(menu.getByRole("menuitem", { name: "描述" }));
    const dialog = within(await screen.findByRole("dialog", { name: /^描述/ }));
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    await ui.click(dialog.getByRole("button", { name: "编辑" }));
    const description = dialog.getByLabelText("账号描述");
    await ui.clear(description);
    await ui.type(description, "更新描述");
    await ui.click(dialog.getByRole("button", { name: mobile ? "保存" : "保存描述" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(21, expect.objectContaining({
      profile: { account_description: "更新描述" },
    })));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^描述/ })).toBeNull());
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
  });

  it("仅库存查看权限的手机详情直达链接回到库存列表", async () => {
    mockH5Viewport();
    grantInventoryWithoutOrderRead();
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderLight(<MemoryRouter initialEntries={["/business/inventory/21/1"]}><InventoryPanel active /></MemoryRouter>);
    expect(await screen.findByRole("searchbox", { name: "搜索库存账号" })).toBeVisible();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
  });

  it.each(["admin", "operator", "employee", "finance", "auditor"])("手机点击库存进入详情，%s 只能在有权限的操作菜单中售出", async (user) => {
    mockH5Viewport();
    const account = { ...inStockRow, actual_cost: "87.50", game_type: "王者荣耀", stock_no: "KU_00001", inventory_age_days: 12 };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(activeStockDetail(account));
    await openPanel([account], user);
    const entry = await screen.findByRole("button", { name: /KU_00001.*HS-2026-0001/ });
    expect(entry).toHaveTextContent("王者荣耀");
    expect(entry).toHaveTextContent("acc-1");
    expect(entry).toHaveTextContent(/12\s*天/);
    expect(entry).toHaveTextContent("87.50");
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
    mockH5Viewport();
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
    mockH5Viewport();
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
    await waitFor(() => expect(ledger).toHaveBeenLastCalledWith(
      expect.objectContaining({ age_gt_days: 7, keyword: "acc", offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    const next = document.querySelector(".ant-pagination-next");
    expect(next).not.toBeNull();
    await ui.click(next!);
    const entry = await screen.findByRole("button", { name: /KU_00002.*HS0022/ });
    const modules = await import("@/business/shared/order_detail/LedgerOrderDetail");
    const warm = vi.spyOn(modules, "preloadLedgerDetail");
    onTestFinished(() => warm.mockRestore());
    fireEvent.pointerDown(entry);
    fireEvent.pointerCancel(entry);
    expect(warm).toHaveBeenCalled();
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
    const scroll = vi.fn();
    const { scrollTo, scrollTop } = document.body;
    document.body.scrollTo = scroll;
    document.body.scrollTop = 217;
    onTestFinished(() => { document.body.scrollTo = scrollTo; document.body.scrollTop = scrollTop; });
    await ui.click(entry);
    expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(22, { fresh: true, imagePreviews: true });
    await ui.click(screen.getByRole("button", { name: "返回库存列表" }));

    expect(await screen.findByRole("button", { name: /KU_00002.*HS0022/ })).toBe(entry);
    expect(entry).toHaveFocus();
    expect(scroll).toHaveBeenCalledWith({ top: 217, behavior: "instant" });
    expect(screen.getByRole("searchbox", { name: "搜索库存账号" })).toHaveValue("acc");
    expect(screen.getByRole("button", { name: "筛选 · 1" })).toBeVisible();
    expect(ledger).toHaveBeenLastCalledWith(
      expect.objectContaining({ age_gt_days: 7, keyword: "acc", offset: 10 }), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await ui.click(screen.getByRole("button", { name: /KU_00002.*HS0022/ }));
    expect(await screen.findByRole("heading", { name: "库存详情" })).toBeVisible();
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2);
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(22, { fresh: true, imagePreviews: true });
  });

  it("手机库存售出后按当前浏览位置返回列表或继续查看订单", () => {
    const { href } = window.location;
    const state = history.state;
    const row = {
      id: 21, order_no: "HS0021", order_type: "HS", trade_date: "2026-10-01",
      status: "ACTIVE", account: inStockRow, inventory_type: "RECOVERY",
    };
    const view = (listed: boolean) => (
      <HashRouter>
        <H5InventoryDetail orderId={21} accountId={1} renderDetail={(item) => <span>{item.order_no}</span>} onLeave={vi.fn()}
          list={{ rows: listed ? [row] : [], listError: false, listLoading: false, displayColumns: [],
            setError: vi.fn(), load: vi.fn(), error: null }}
          detail={{ inlineEditId: null, orderExecutionDetails: {}, orderExecutionLoading: {}, loadOrderExecution: vi.fn() }} />
      </HashRouter>
    );
    try {
      for (const switched of [false, true]) {
        history.replaceState(null, "", "#/business/inventory/21/1");
        const panel = renderLight(view(true));
        expect(screen.getByText("HS0021")).toBeVisible();
        // 模拟地址已变化，路由尚未完成渲染时库存刷新返回。
        if (switched) history.replaceState(null, "", "#/business/ledger");
        panel.rerender(view(false));
        expect(screen.queryByText("HS0021")).toBeNull();
        expect(window.location.hash).toBe(switched ? "#/business/ledger" : "#/business/inventory");
        panel.unmount();
      }
    } finally {
      history.replaceState(state, "", href);
    }
  });

  it("手机直达库存详情时能加载当前列表页之外的账号并返回列表", async () => {
    mockH5Viewport();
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
    mockH5Viewport();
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
    expect(screen.getByLabelText("正在加载库存详情")).toBeVisible();
    await act(async () => finish(execution));
    expect(screen.getByText("未找到这条库存")).toBeVisible();
    expect(screen.queryByLabelText("正在加载库存详情")).toBeNull();
    expect(screen.queryByRole("button", { name: "操作" })).toBeNull();
  });

  it("手机库存空结果可清空搜索和深链库龄，按原排序查看第一页", async () => {
    mockH5Viewport();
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
    }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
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

  it("手机从空库存搜索账号并重新加载匹配的库存记录", async () => {
    mockH5Viewport();
    const ledger = vi.mocked(stocksApi.inventoryLedger);
    ledger.mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderInventory("employee");

    expect(await screen.findByText("暂无账号")).toBeVisible();
    expect(screen.queryByRole("button", { name: "清空查询条件" })).toBeNull();
    ledger.mockRejectedValueOnce(new Error("测试查询失败"));
    const input = screen.getByRole("searchbox", { name: "搜索库存账号" });
    fireEvent.change(input, { target: { value: "acc-1" } });
    expect(await screen.findByText("库存数据不可用，请点击重新加载")).toBeVisible();
    expect(screen.queryByRole("button", { name: "清空查询条件" })).toBeNull();
    ledger.mockResolvedValueOnce(inventoryLedgerResponse([{
      account: inStockRow,
      order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }]) as never);
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("acc-1")).toBeVisible();
    expect(input).toHaveValue("acc-1");
    expect(screen.queryByRole("button", { name: "清空查询条件" })).toBeNull();
  });


});
