import { clearApiCache } from "@/shared/api/client";
import { clearSessionCounts, readSessionCounts, saveSessionCounts } from "@/shared/api/sessionCounts";
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { setAntdDateRange } from "@fixtures/shared/ui/antdRange";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { customersApi } from "@/shared/api/customers.api";
import { currentReportPeriod } from "@/shared/lib/reportPeriod";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { gameTypesApi } from "@/shared/api/misc.api";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { summaryEntry } from "@/workbench/overview/summaryEntry";
import { useWorkbenchSummary } from "@/workbench/overview/useWorkbenchSummary";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/workbench.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/notifications.api");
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
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  vi.mocked(workbenchApi.summary).mockImplementation(async (period) =>
    workbenchSummary({ period: period === undefined ? currentReportPeriod() : period }));
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.syncReminders).mockResolvedValue({ created: 0 });
  vi.mocked(notificationsApi.profitDetails).mockResolvedValue([]);
});

describe("WorkbenchPage.deep：失败路径/计数/未覆盖入口", () => {
  it("工作台首帧直接展示同会话当期已完成的汇总，旧范围和其他周期不能复用", async () => {
    const previous = window.location.href;
    const period = currentReportPeriod();
    const fresh = workbenchSummary({ period, personal_orders: 17 });
    try {
      window.history.replaceState(null, "", "#/workbench");
      for (const kind of ["current", "expired", "other"]) {
        const offered = kind === "other" ? workbenchSummary({ period: null, personal_orders: 42 }) : fresh;
        summaryEntry.offer(Promise.resolve(offered), () => kind !== "expired");
        await Promise.resolve();
        const view = renderHook(() => useWorkbenchSummary(true, period, true, period));
        expect(view.result.current.loading).toBe(kind !== "current");
        expect(view.result.current.summary).toBe(kind === "current" ? fresh : null);
        await waitFor(() => expect(view.result.current.loading).toBe(false));
        expect(view.result.current.summary?.period).toEqual(period);
        expect(summaryEntry.peek()).toBeUndefined();
        if (kind === "current") expect(workbenchApi.summary).not.toHaveBeenCalled();
        view.unmount();
      }
      expect(workbenchApi.summary).toHaveBeenCalledTimes(2);

      // 汇总先返回时不发布未核验数据，周期就绪后只消费一次。
      vi.mocked(workbenchApi.summary).mockClear().mockResolvedValueOnce(fresh);
      const view = renderHook(({ ready }) => useWorkbenchSummary(true, period, ready, period),
        { initialProps: { ready: false } });
      const pending = view.result.current;
      await act(async () => { await Promise.resolve(); });
      expect(view.result.current).toBe(pending);
      expect(view.result.current.summary).toBeNull();
      expect(view.result.current.loading).toBe(true);
      view.rerender({ ready: true });
      await waitFor(() => expect(view.result.current.summary).toBe(fresh));
      expect(view.result.current.loading).toBe(false);
      expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
      view.unmount();
    } finally {
      summaryEntry.clear();
      window.history.replaceState(null, "", previous);
    }
  });

  it("手机工作台仅读取同一身份和周期的短期数量快照，写入失效或过期后不再使用", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      saveSessionCounts("a/team1/read/month", [2, null]);
      expect(readSessionCounts("a/team1/read/month")).toEqual([2, null]);
      for (const key of ["b/team1/read/month", "a/team2/read/month", "a/team1/limited/month", "a/team1/read/all"]) {
        saveSessionCounts("a/team1/read/month", [2, null]);
        expect(readSessionCounts(key)).toBeUndefined();
      }
      saveSessionCounts("a", [3]);
      clearApiCache();
      expect(readSessionCounts("a")).toBeUndefined();
      saveSessionCounts("a", [3]);
      now.mockReturnValue(130_000);
      expect(readSessionCounts("a")).toBeUndefined();
    } finally {
      now.mockRestore();
      clearSessionCounts();
    }
  });

  it("手机工作台快照不包含收益，刷新期间只预览数量，旧会话响应不能回填快照", async () => {
    const period = currentReportPeriod();
    const initial = workbenchSummary({ period, personal_orders: 8, personal_earnings: "9234.56" });
    vi.mocked(workbenchApi.summary).mockResolvedValueOnce(initial);
    const mount = () => renderHook(() => useWorkbenchSummary(true, period, true, period, "mobile"));
    const first = mount();
    await waitFor(() => expect(first.result.current.summary).toEqual(initial));
    first.unmount();
    expect(readSessionCounts("mobile")?.[0]).toBe(8);
    expect(sessionStorage.getItem("erp.session-counts.v1")).not.toContain("9234.56");
    let finish!: (data: typeof initial) => void;
    vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const next = mount();
    expect(next.result.current.preview?.[0]).toBe(8);
    expect(next.result.current.summary).toBeNull();
    clearApiCache();
    await act(async () => finish(initial));
    expect(readSessionCounts("mobile")).toBeUndefined();
    next.unmount();
  });

  it("旧刷新回调使用最新周期，页面停用后不再请求", async () => {
    const first = { from: "2026-10-01", to: "2026-10-31" };
    const second = { from: "2026-11-01", to: "2026-11-30" };
    vi.mocked(workbenchApi.summary).mockImplementation(async (period) => workbenchSummary({ period: period ?? null }));
    const { result, rerender, unmount } = renderHook(({ active, period }) => useWorkbenchSummary(active, period, true, period), {
      initialProps: { active: true, period: first },
    });
    await waitFor(() => expect(result.current.summary?.period).toEqual(first));
    const oldReload = result.current.loadSummary;
    rerender({ active: true, period: second });
    await waitFor(() => expect(result.current.summary?.period).toEqual(second));
    await act(async () => { await oldReload(); });
    expect(workbenchApi.summary).toHaveBeenLastCalledWith(second);
    expect(result.current.summary?.period).toEqual(second);
    const count = vi.mocked(workbenchApi.summary).mock.calls.length;
    rerender({ active: false, period: second });
    await act(async () => { await oldReload(); });
    expect(workbenchApi.summary).toHaveBeenCalledTimes(count);
    rerender({ active: true, period: second });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(count + 1));
    unmount();
    await act(async () => { await oldReload(); });
    expect(workbenchApi.summary).toHaveBeenCalledTimes(count + 1);
  });
  it("总览返回错误周期时显示错误并可重试", async () => {
    const period = { from: "2026-11-01", to: "2026-11-30" };
    const other = { from: "2026-10-01", to: "2026-10-31" };
    vi.mocked(workbenchApi.summary)
      .mockResolvedValueOnce(workbenchSummary({ period: other, orders: { total_count: 99 } }))
      .mockResolvedValueOnce(workbenchSummary({ period, orders: { total_count: 7 } }));
    const { result } = renderHook(() => useWorkbenchSummary(true, period, true, period));
    await waitFor(() => expect(result.current.error?.message).toBe("业务总览周期不一致，请重新加载"));
    expect(result.current.summary).toBeNull();
    expect(result.current.loading).toBe(false);
    await act(async () => { await result.current.loadSummary(); });
    expect(result.current.error).toBeNull();
    expect(result.current.summary?.orders?.total_count).toBe(7);
  });

  it("预加载周期不符且校正仍错误时停止加载并提示", async () => {
    const period = { from: "2026-11-01", to: "2026-11-30" };
    const other = { from: "2026-10-01", to: "2026-10-31" };
    let finish!: (value: ReturnType<typeof workbenchSummary>) => void;
    vi.mocked(workbenchApi.summary)
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(workbenchSummary({ period: other }));
    const { result, rerender } = renderHook(({ ready }) => useWorkbenchSummary(true, period, ready, period), { initialProps: { ready: false } });
    rerender({ ready: true });
    await act(async () => { finish(workbenchSummary({ period: other })); });
    await waitFor(() => expect(result.current.error?.message).toBe("业务总览周期不一致，请重新加载"));
    expect(result.current.loading).toBe(false);
    expect(result.current.summary).toBeNull();
    expect(workbenchApi.summary).toHaveBeenCalledTimes(2);
  });

  it("周期就绪时预加载返回空值，会重新加载当前周期", async () => {
    const period = { from: "2026-11-01", to: "2026-11-30" };
    let finish!: (value: never) => void;
    vi.mocked(workbenchApi.summary)
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(workbenchSummary({ period, orders: { total_count: 7 } }));
    const { result, rerender } = renderHook(({ ready }) => useWorkbenchSummary(true, period, ready, period), { initialProps: { ready: false } });
    rerender({ ready: true });
    await act(async () => { finish(null as never); });
    await waitFor(() => expect(result.current.summary?.orders?.total_count).toBe(7));
    expect(result.current.error).toBeNull();
  });

  it("周期就绪时复用的首次请求失败，会重新加载当前周期", async () => {
    const period = { from: "2026-11-01", to: "2026-11-30" };
    let rejectInitial!: (error: Error) => void;
    vi.mocked(workbenchApi.summary)
      .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectInitial = reject; }))
      .mockResolvedValueOnce(workbenchSummary({ period, orders: { total_count: 7 } }));
    const { result, rerender } = renderHook(
      ({ ready }) => useWorkbenchSummary(true, period, ready, period),
      { initialProps: { ready: false } },
    );
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(1));
    rerender({ ready: true });
    await act(async () => rejectInitial(new Error("initial request failed")));
    await waitFor(() => expect(result.current.summary?.orders?.total_count).toBe(7));
    expect(workbenchApi.summary).toHaveBeenLastCalledWith(period);
  });

  it("首次请求在周期就绪前失败后，周期就绪会发起新请求", async () => {
    const period = { from: "2026-11-01", to: "2026-11-30" };
    vi.mocked(workbenchApi.summary)
      .mockRejectedValueOnce(new Error("initial request failed"))
      .mockResolvedValueOnce(workbenchSummary({ period, orders: { total_count: 7 } }));
    const { result, rerender } = renderHook(
      ({ ready }) => useWorkbenchSummary(true, period, ready, period),
      { initialProps: { ready: false } },
    );
    await waitFor(() => expect(result.current.error?.message).toBe("initial request failed"));
    rerender({ ready: true });
    await waitFor(() => expect(result.current.summary?.orders?.total_count).toBe(7));
    expect(workbenchApi.summary).toHaveBeenLastCalledWith(period);
  });

  it("快捷入口建单成功后关闭弹窗并刷新业务总览", async () => {
    seedOptionSets();
    seedOrderFormFields();
    vi.mocked(orderTypesApi.list).mockResolvedValue([{ id: 1, code: "HS", name: "回收", is_active: true }]);
    vi.mocked(customersApi.options).mockResolvedValue([]);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, name: "主账户", code: "MAIN", status: "ACTIVE" }] as never);
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true,
      channel_regions: [{ value: "channel_01", label: "安卓一区" }] }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "系统管理员", is_active: true }] as never);
    vi.mocked(ordersApi.create).mockResolvedValue({ id: 31, order_no: "HS0031", status: "ACTIVE" } as never);
    vi.mocked(workbenchApi.summary)
      .mockResolvedValueOnce(workbenchSummary({ period: currentReportPeriod(), orders: { total_count: 1 } }))
      .mockResolvedValue(workbenchSummary({ period: currentReportPeriod(), orders: { total_count: 2 } }));

    renderLight(<WorkbenchPage />, { user: "admin" });
    const total = screen.getByTestId("workbench-orders");
    expect(await within(total).findByText("1")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /自营·回收/ }));
    expect(await screen.findByText("新建回收订单", {}, { timeout: 10_000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("游戏类型")).toBeEnabled());
    await ui.click(screen.getByLabelText("游戏类型"));
    await ui.click(await screen.findByText("王者荣耀", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("游戏账号"), "recovery-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await ui.click(screen.getByLabelText("渠道／区服"));
    await ui.click(await screen.findByText("安卓一区", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("客户"), "张三");
    // 新建客户必须选来源，否则提交被校验拦截；走与建单页一致的新建→选来源流程。
    await ui.click(await screen.findByRole("button", { name: "新建客户：张三" }));
    await ui.click(screen.getByLabelText("客户来源"));
    await ui.click(await screen.findByRole("option", { name: "微博" }));
    await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
    const pool = screen.getByText("请选择资金账户", { exact: true });
    await ui.click(pool.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("主账户", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));

    await waitFor(() => expect(ordersApi.create).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("新建回收订单")).not.toBeInTheDocument());
    expect(await within(total).findByText("2")).toBeInTheDocument();
    expect(workbenchApi.summary).toHaveBeenCalledTimes(2);
  });


  it("查看人可进入本人订单，未授权的客户数量和入口保持不可用", async () => {
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({
      period: currentReportPeriod(), personal_orders: 4, personal_customers: 3,
    }));
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "viewer" });
    const orders = await screen.findByTestId("workbench-personal-orders");
    await waitFor(() => expect(orders).toHaveTextContent("4"));
    const customers = screen.getByTestId("workbench-personal-customers");
    expect(within(customers).getByText("-")).toBeVisible();
    expect(customers).not.toHaveAttribute("role", "button");
    await ui.click(orders);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("/business/ledger?mine=true"));
  });

  it("没有订单权限时个人订单和客户数显示占位且不可跳转", async () => {
    const navigate = vi.fn();
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({ period: currentReportPeriod(), orders: null, personal_orders: null, personal_customers: null, inventory: null, installments: null }));
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    await screen.findByRole("tab", { name: "最新消息" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("region", { name: "我的业务总览" })).toHaveAttribute("aria-busy", "false"));
    for (const id of ["workbench-personal-orders", "workbench-personal-customers"]) {
      const card = screen.getByTestId(id);
      await waitFor(() => expect(within(card).getByText("-")).toBeInTheDocument());
      expect(card).not.toHaveAttribute("role", "button");
    }
  });

  it("错误横幅重试：点「重新加载」再次请求订单汇总", async () => {
    vi.mocked(workbenchApi.summary).mockRejectedValue(new Error("workbench down"));
    renderLight(<WorkbenchPage />, { user: "admin" });
    expect(await screen.findAllByText(/workbench down/)).toBeTruthy();
    const alerts = screen.getByRole("region", { name: "我的消息" });
    expect(await within(alerts).findByText("暂无消息")).toBeInTheDocument();
    const totalCard = (await screen.findByText("订单总量")).closest(".ui-stat") as HTMLElement;
    const customerCard = (await screen.findByText("我的客户数")).closest(".ui-stat") as HTMLElement;
    expect(within(totalCard).getByText("-")).toBeInTheDocument();
    expect(within(customerCard).getByText("-")).toBeInTheDocument();
    expect(within(totalCard).queryByText("0")).toBeNull();
    expect(within(customerCard).queryByText("0")).toBeNull();
    const requestsBeforeRetry = vi.mocked(workbenchApi.summary).mock.calls.length;
    await ui.click(screen.getAllByRole("button", { name: /重新加载/ })[0]);
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(requestsBeforeRetry + 1));
  });

  it("我的当期卡片展示当前登录用户的订单数与分润收益", async () => {
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({
      period: currentReportPeriod(),
      orders: { total_count: 3 },
      personal_orders: 2,
      personal_customers: 2,
      personal_earnings: "123.45",
    }));
    renderLight(<WorkbenchPage />, { user: "operator" });

    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(1));
    const orderCard = (await screen.findByText("我的订单")).closest(".ui-stat") as HTMLElement;
    const totalCard = (await screen.findByText("订单总量")).closest(".ui-stat") as HTMLElement;
    const customerCard = (await screen.findByText("我的客户数")).closest(".ui-stat") as HTMLElement;
    const earningsCard = screen.getByText("我的收益").closest(".ui-stat") as HTMLElement;
    expect(await within(orderCard).findByText("2")).toBeInTheDocument();
    expect(within(totalCard).getByText("3")).toBeInTheDocument();
    expect(within(customerCard).getByText("2")).toBeInTheDocument();
    expect(within(earningsCard).getByText("123.45")).toBeInTheDocument();
    await ui.hover(within(earningsCard).getByRole("button", { name: "我的收益说明" }));
    expect(await screen.findByText("本人分润基数")).toBeInTheDocument();
    expect(within(earningsCard).queryByText("999.99")).toBeNull();
  });

  it("业务总览和异常概览跳转对应明细并携带当前周期与状态", async () => {
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({
      inventory: { account_count: 1, aging_count: 1, overdue_count: 1 },
      installments: { total_count: 1, overdue_count: 1 },
    }));
    const onWorkbenchNavigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={onWorkbenchNavigate} />, { user: "admin" });

    await waitFor(() => expect(screen.getAllByLabelText("当期日期区间")[0]).toBeEnabled());
    await setAntdDateRange(document.body, ui, "2026-11-01", "2026-11-16");
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith({ from: "2026-11-01", to: "2026-11-16" }));
    await waitFor(() => expect(screen.getByTestId("workbench-personal-orders")).toHaveAttribute("role", "button"));
    await ui.click((await screen.findByText("我的订单")).closest(".ui-stat") as HTMLElement);
    await ui.click(screen.getByText("我的收益").closest(".ui-stat") as HTMLElement);
    await ui.click((await screen.findByText("在库账号")).closest(".ui-stat") as HTMLElement);
    await ui.click(screen.getByText("订单总量").closest(".ui-stat") as HTMLElement);
    await ui.click(screen.getByText("我的客户数").closest(".ui-stat") as HTMLElement);
    await ui.click(screen.getByText("分期合约").closest(".ui-stat") as HTMLElement);
    await ui.click(screen.getByRole("button", { name: /查看逾期合约/ }));
    await ui.click(screen.getByRole("button", { name: /查看库存/ }));

    expect(onWorkbenchNavigate.mock.calls).toEqual([
      ["/business/ledger?mine=true&trade_date_from=2026-11-01&trade_date_to=2026-11-16"],
      ["/operations?tab=my-earnings&from=2026-11-01&to=2026-11-16"],
      ["/business/inventory?filters=all"],
      ["/business/ledger?trade_date_from=2026-11-01&trade_date_to=2026-11-16"],
      ["/customers?mine_orders=true&trade_date_from=2026-11-01&trade_date_to=2026-11-16"],
      ["/business/collections?filters=all"],
      ["/business/collections?status=OVERDUE"],
      ["/business/inventory?age_gt_days=30"],
    ]);
  });

});
