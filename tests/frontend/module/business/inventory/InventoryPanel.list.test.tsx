import { act, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { BusinessSearch } from "@/business/shared/businessSearch";
import { useInventoryList } from "@/business/inventory/InventoryPanel/list/useInventoryList";
import { mergeInventoryAccount } from "@/business/inventory/InventoryPanel/types";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { clearApiCache } from "@/shared/api/client";
import { stocksApi } from "@/shared/api/stocks.api";
import * as listColumns from "@/shared/lib/lists/listColumns";
import { orderCashflowDetails, inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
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

beforeEach(() => {
  ui = setupInventoryWrite();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([{ id: 1, flow_no: "CF0001", kind: "MANUAL", rebate_id: null, note: "手续费", direction: "OUT", amount: "100.00", created_at: "2026-10-15T10:20:00", operator_user_ids: [1], operator: "admin" }], { count_out: 1, total_out: "100.00" }));
});

describe("InventoryPanel：写入与长路径", () => {
  it("库存列配置延迟返回时保留已输入的账号，首次汇总只请求该账号", async () => {
    let ready = false;
    const original = listColumns.useListDefaults;
    const defaults = vi.spyOn(listColumns, "useListDefaults").mockImplementation((...args) => ({ ...original(...args), ready }));
    const api = vi.mocked(stocksApi.inventoryLedger).mockClear().mockResolvedValue(inventoryLedgerResponse([]));
    function Probe() {
      const list = useInventoryList({});
      return <input aria-label="搜索库存账号" value={list.keyword} onChange={e => list.setKeyword(e.target.value)} />;
    }
    try {
      const view = renderLight(<Probe />, { user: "admin" });
      const input = screen.getByLabelText("搜索库存账号");
      await ui.type(input, "cycle-123");
      expect(api).not.toHaveBeenCalled();
      ready = true;
      await act(async () => { view.rerender(<Probe />); });
      expect(input).toHaveValue("cycle-123");
      expect(api.mock.calls.map(([params]) => params?.keyword)).toEqual(["cycle-123"]);
    } finally {
      defaults.mockRestore();
    }
  });
  it("库存移除后旧快照不能继续显示旧汇总，重试同步后恢复", async () => {
    const stale = inventoryLedgerResponse([{
      account: accounts[0], order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }], { stats: { account_count: 1, in_transit_cost: "100.00", over_7d_count: 0, over_30d_count: 0 } });
    const fresh = inventoryLedgerResponse([], { stats: { account_count: 0, in_transit_cost: "0.00", over_7d_count: 0, over_30d_count: 0 } });
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValueOnce(stale as never).mockResolvedValueOnce(stale as never).mockResolvedValueOnce(fresh as never);
    function Probe() {
      const list = useInventoryList({});
      return <><span>{`汇总:${list.inventoryStats?.account_count ?? "不可用"}`}</span>
        <span>{list.error?.message ?? "无错误"}</span><span>{list.rows.map((row) => row.account.game_account).join(",")}</span>
        <button onClick={() => { list.markLocallyRemoved(1); list.setRows([]); void list.load(); }}>取消入库</button>
        <button onClick={() => void list.load()}>重试</button></>;
    }
    renderLight(<Probe />, { user: "admin" });
    expect(await screen.findByText("汇总:1")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "取消入库" }));
    expect(await screen.findByText("库存数据尚未同步，请重新加载")).toBeVisible();
    expect(screen.getByText("汇总:不可用")).toBeVisible();
    expect(screen.queryByText("acc-1")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("汇总:0")).toBeVisible();
    expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.any(Object), { fresh: true, signal: expect.any(AbortSignal) });
    expect(screen.getByText("无错误")).toBeVisible();
  });
  it("库存断连后自动补读当前查询，切到其他页面后停止补读", async () => {
    const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    const listApi = vi.mocked(stocksApi.inventoryLedger).mockClear()
      .mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(inventoryLedgerResponse([], { facet_total: 5, type_counts: { RECOVERY: 3 } }))
      .mockRejectedValueOnce(offline);
    function Probe({ active }: { active: boolean }) {
      const list = useInventoryList({ active });
      return <button onClick={() => void list.load()}>{list.error ? "加载失败" : "库存 " + list.countInventoryRows()}</button>;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    await screen.findByText("加载失败");
    await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
    await ui.click(await screen.findByText("库存 5"));
    await screen.findByText("加载失败");
    view.rerender(<Probe active={false} />);
    await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
    expect(listApi).toHaveBeenCalledTimes(3);
  });

  it("库存分类加载失败后重试可查看全部和回收数量", async () => {
    vi.mocked(stocksApi.inventoryLedger)
      .mockResolvedValueOnce({ ...inventoryLedgerResponse([]), type_counts: null } as never)
      .mockResolvedValueOnce(inventoryLedgerResponse([], { facet_total: 5, type_counts: { RECOVERY: 3 } }));
    function Probe() {
      const list = useInventoryList({});
      return list.error ? <button onClick={() => void list.load()}>重新查询库存</button>
        : <span>{`全部 ${list.countInventoryRows()} 回收 ${list.countInventoryRows("RECOVERY")}`}</span>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "重新查询库存" }));
    expect(await screen.findByText("全部 5 回收 3")).toBeVisible();
  });
  it("库存游戏选项异常时显示错误并能重新加载", async () => {
    vi.mocked(stocksApi.inventoryLedger)
      .mockResolvedValueOnce({ ...inventoryLedgerResponse([]), game_types: null } as never)
      .mockResolvedValueOnce(inventoryLedgerResponse([], { total: -1 }) as never);
    function Probe() {
      const list = useInventoryList({});
      return <><span>{list.error?.message}</span><button disabled={list.listLoading} onClick={() => void list.load()}>重试库存</button></>;
    }
    renderLight(<Probe />, { user: "admin" });
    expect(await screen.findByText("库存列表数据不完整，请重新加载")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重试库存" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "重试库存" })).toBeEnabled());
    expect(screen.getByText("库存列表数据不完整，请重新加载")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "重试库存" }));
    await waitFor(() => expect(screen.queryByText("库存列表数据不完整，请重新加载")).toBeNull());
  });
  it("库存页面停用或卸载后旧刷新回调不再发起请求", async () => {
    let reload!: () => Promise<void>;
    function Probe({ active }: { active: boolean }) {
      reload = useInventoryList({ active }).load;
      return null;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalled());
    const oldReload = reload;
    view.rerender(<Probe active={false} />);
    const before = vi.mocked(stocksApi.inventoryLedger).mock.calls.length;
    await act(async () => { await oldReload(); });
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(before);
    view.unmount();
    await act(async () => { await oldReload(); });
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(before);
  });
  it("账号改游戏后不沿用旧游戏名称", () => {
    const row = mergeInventoryAccount({ id: 21, order_no: "HS0001", order_type: "HS", status: "ACTIVE", account_game_type: "OLD", account_game_type_label: "旧游戏" } as never, { ...accounts[0], game_type: "NEW" });
    expect(row.account_game_type).toBe("NEW");
    expect(row.account_game_type_label).toBeNull();
  });
  it("售出移除后切换页面，不因其他页缺少该账号而重新显示旧库存", async () => {
    const stale = inventoryLedgerResponse([{
      account: accounts[0],
      order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }]);
    let serverVisible = true;
    vi.mocked(stocksApi.inventoryLedger).mockImplementation(async (params) => (
      params.offset ? inventoryLedgerResponse([], { total: 11 }) : !serverVisible ? inventoryLedgerResponse([]) : stale
    ) as never);
    function ListProbe() {
      const list = useInventoryList({});
      return <><button onClick={() => { list.markLocallyRemoved(1); list.setRows([]); }}>售出</button>
        <button onClick={() => list.setPage(2)}>第二页</button><button onClick={() => list.setPage(1)}>第一页</button>
        <button onClick={() => { serverVisible = false; void list.load(); }}>确认售出</button>
        <button onClick={() => { serverVisible = true; void list.load(); }}>恢复库存</button>
        <span>{list.rows.map((row) => row.account.game_account).join(",")}</span></>;
    }
    renderLight(<ListProbe />, { user: "admin" });
    expect(await screen.findByText("acc-1")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "售出" }));
    await ui.click(screen.getByRole("button", { name: "第二页" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 10 }), { fresh: true, signal: expect.any(AbortSignal) }));
    await ui.click(screen.getByRole("button", { name: "第一页" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }), { fresh: true, signal: expect.any(AbortSignal) }));
    expect(screen.queryByText("acc-1")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认售出" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(4));
    await ui.click(screen.getByRole("button", { name: "恢复库存" }));
    expect(await screen.findByText("acc-1")).toBeInTheDocument();
  });

  it("售出后切页打断移除核对，退款回库后强刷可重新显示同一账号", async () => {
    const page = inventoryLedgerResponse([{
      account: accounts[0],
      order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }]);
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(page as never);
    function Probe({ active }: { active: boolean }) {
      const list = useInventoryList({ active });
      return <><button onClick={() => { list.markLocallyRemoved(1); list.setRows([]); void list.load(); }}>售出</button>
        <span>{list.rows.map(row => row.account.game_account).join(",")}</span></>;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    await screen.findByText("acc-1");
    vi.mocked(stocksApi.inventoryLedger).mockImplementationOnce(() => new Promise(() => {}));
    await ui.click(screen.getByRole("button", { name: "售出" }));
    expect(screen.queryByText("acc-1")).toBeNull();
    view.rerender(<Probe active={false} />);
    clearApiCache(); // 退款写入成功后清除前一次读取的缓存。
    view.rerender(<Probe active />);
    expect(await screen.findByText("acc-1")).toBeVisible();
    expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.anything(), { fresh: true, signal: expect.any(AbortSignal) });
  });

  it("库存末页售出后回到仍有数据的最后一页", async () => {
    let total = 11;
    const row = (index: number) => ({
      account: accounts[index],
      order: { id: 21 + index, order_no: `HS000${index + 1}`, order_type: "HS", account_id: index + 1, status: "ACTIVE" },
    });
    vi.mocked(stocksApi.inventoryLedger).mockImplementation(async ({ offset }) => (
      inventoryLedgerResponse(offset ? (total > 10 ? [row(1)] : []) : [row(0)], { total })
    ) as never);
    function ListProbe() {
      const list = useInventoryList({});
      return <><button onClick={() => list.setPage(2)}>第二页</button>
        <button onClick={() => { total = 10; void list.load(); }}>售出后刷新</button>
        <span>{`第${list.page}页:${list.rows.map((item) => item.account.game_account).join(",")}`}</span></>;
    }
    renderLight(<ListProbe />, { user: "admin" });
    await screen.findByText("第1页:acc-1");
    await ui.click(screen.getByRole("button", { name: "第二页" }));
    await screen.findByText("第2页:acc-2");
    await ui.click(screen.getByRole("button", { name: "售出后刷新" }));
    await screen.findByText("第1页:acc-1");
  });

  it("库存写入完成时按当前筛选刷新，不恢复提交前的旧列表", async () => {
    const row = (index: number) => ({
      account: accounts[index],
      order: { id: 21 + index, order_no: `HS000${index + 1}`, order_type: "HS", account_id: index + 1, status: "ACTIVE" },
    });
    vi.mocked(stocksApi.inventoryLedger).mockImplementation(async ({ sort_desc }) => (
      inventoryLedgerResponse([row(sort_desc ? 0 : 1)])
    ) as never);
    function ListProbe() {
      const list = useInventoryList({});
      const pendingRefresh = useRef<(() => Promise<void>) | undefined>(undefined);
      return <><button onClick={() => { pendingRefresh.current = list.load; }}>开始写入</button>
        <button onClick={() => list.setSortDesc(false)}>切换排序</button>
        <button onClick={() => void pendingRefresh.current?.()}>写入完成</button>
        <span>{`库存:${list.rows.map((item) => item.account.game_account).join(",")}`}</span></>;
    }
    renderLight(<ListProbe />, { user: "admin" });
    await screen.findByText("库存:acc-1");
    await ui.click(screen.getByRole("button", { name: "开始写入" }));
    await ui.click(screen.getByRole("button", { name: "切换排序" }));
    await screen.findByText("库存:acc-2");
    await ui.click(screen.getByRole("button", { name: "写入完成" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ sort_desc: false }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.getByText("库存:acc-2")).toBeInTheDocument();
  });

  it("库存返回原查询时恢复滚动并展示原汇总，后台读取完成后更新", async () => {
    type Ledger = Awaited<ReturnType<typeof stocksApi.inventoryLedger>>;
    let finish!: (data: Ledger) => void;
    const pending = new Promise<Ledger>(resolve => { finish = resolve; });
    const api = vi.mocked(stocksApi.inventoryLedger).mockClear()
      .mockResolvedValueOnce(inventoryLedgerResponse([], { total: 5 }))
      .mockReturnValueOnce(pending);
    function Probe({ active }: { active: boolean }) {
      const list = useInventoryList({ active });
      return <span>{list.listLoading ? "加载中" : "总数" + list.totalCount}</span>;
    }
    const view = renderLight(<Probe active />, { user: "admin" });
    const body = document.body;
    const original = body.scrollTop;
    try {
      await screen.findByText("总数5");
      body.scrollTop = 120;
      body.dispatchEvent(new Event("scroll"));
      view.rerender(<Probe active={false} />);
      body.scrollTop = 0;
      body.dispatchEvent(new Event("scroll"));
      view.rerender(<Probe active />);
      expect(body.scrollTop).toBe(120);
      expect(screen.getByText("总数5")).toBeVisible();
      expect(api).toHaveBeenCalledTimes(2);
      await act(async () => { finish(inventoryLedgerResponse([], { total: 4 })); await pending; });
      expect(await screen.findByText("总数4")).toBeVisible();
    } finally {
      body.scrollTop = original;
    }
  });

  it("库存重新激活时共享搜索词改变回到第一页，搜索词未变保留原页", async () => {
    const api = vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([], { total: 31 }));
    function Probe({ active }: { active: boolean }) {
      const list = useInventoryList({ active });
      return <button onClick={() => list.setPage(2)}>第二页</button>;
    }
    const panel = (active: boolean, keyword: string) =>
      <BusinessSearch.Provider value={{ keyword, setKeyword: vi.fn() }}><Probe active={active} /></BusinessSearch.Provider>;
    const view = renderLight(panel(true, "旧账号"), { user: "admin" });
    await waitFor(() => expect(api).toHaveBeenCalled());
    await ui.click(screen.getByRole("button", { name: "第二页" }));
    await waitFor(() => expect(api.mock.lastCall?.[0]?.offset).toBe(10));
    for (const [keyword, offset] of [["旧账号", 10], ["新账号", 0]] as const) {
      view.rerender(panel(false, ""));
      api.mockClear();
      view.rerender(panel(true, keyword));
      await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
      expect(api.mock.calls[0][0]).toMatchObject({ keyword, offset });
      expect(api.mock.calls[0][1]).toMatchObject({ fresh: true });
    }
  });

  it("重新进入库存时先恢复第一页和默认库龄，再发一次请求", async () => {
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([], { total: 11 }) as never);
    function ListProbe({ active, reminder = true }: { active: boolean; reminder?: boolean }) {
      const list = useInventoryList({ active, initialAgeGtDays: reminder ? 30 : undefined });
      return <><button onClick={() => { list.setAgeGtDays(7); list.setGameTypeFilter("旧游戏"); list.setNonzeroTransitCost(true); }}>选择库龄</button>
        <button onClick={() => list.setPage(2)}>第二页</button></>;
    }
    const view = renderLight(<ListProbe active />, { user: "admin" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ age_gt_days: 30, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await ui.click(screen.getByRole("button", { name: "选择库龄" }));
    await ui.click(screen.getByRole("button", { name: "第二页" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, offset: 10 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    view.rerender(<ListProbe active={false} />);
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    view.rerender(<ListProbe active reminder={false} />);
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({
      age_gt_days: 7, game_type: "旧游戏", nonzero_transit_cost: true, offset: 10,
    }), expect.anything()));
    view.rerender(<ListProbe active={false} />);
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    view.rerender(<ListProbe active />);
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ age_gt_days: 30, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
    const query = vi.mocked(stocksApi.inventoryLedger).mock.calls[0][0];
    expect(query?.game_type).toBeUndefined();
    expect(query?.nonzero_transit_cost).toBeUndefined();
  });
  it.each(["success", "failure"])("库存筛选切换后忽略较旧请求的%s结果", async (oldResult) => {
    let resolveOld!: (value: Awaited<ReturnType<typeof stocksApi.inventoryLedger>>) => void;
    let rejectOld!: (error: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof stocksApi.inventoryLedger>>>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    vi.mocked(stocksApi.inventoryLedger).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(inventoryLedgerResponse([{
      account: { ...accounts[0], game_account: "新结果" },
      order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }], { stats: { account_count: 1, in_transit_cost: "100", over_7d_count: 0, over_30d_count: 0 } }) as never);
    function ListProbe() {
      const list = useInventoryList({});
      return <><button onClick={() => list.setKeyword("新条件")}>筛选</button>
        <span>{list.rows.map((row) => row.account.game_account).join(",")}</span>
        <span>{list.error?.message ?? "无错误"}</span></>;
    }
    renderLight(<ListProbe />, { user: "admin" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "筛选" }));
    expect(await screen.findByText("新结果")).toBeInTheDocument();
    await act(async () => {
      if (oldResult === "failure") rejectOld(new Error("旧请求失败"));
      else resolveOld(inventoryLedgerResponse([{ account: { ...accounts[0], game_account: "旧结果" }, order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE" } }]) as never);
    });
    expect(screen.getByText("新结果")).toBeInTheDocument();
    expect(screen.getByText("无错误")).toBeInTheDocument();
    expect(screen.queryByText("旧结果")).not.toBeInTheDocument();
  });
});
