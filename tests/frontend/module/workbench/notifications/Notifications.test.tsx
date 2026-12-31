import { pageLoaders } from "@/app/pageLoaders";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { prepareInboxEntry, readInboxPage } from "@/workbench/notifications/inboxEntry";
import { Notifications } from "@/workbench/notifications/Notifications";
import { ProfitNotificationModal } from "@/workbench/notifications/ProfitNotificationModal";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { reportsApi } from "@/shared/api/reports.api";
import { clearOptionSetsCache, loadOptionSets } from "@/shared/lib/options/optionSets";
import { optionSetsApi } from "@/shared/api/options.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";
import { useSession } from "@/shared/state/session";

const pendingCashflow = vi.hoisted(() => ({ promise: null as Promise<void> | null }));
vi.mock("@/business/shared/order_detail/OrderDetail", () => ({ OrderDetail: ({ contextOrderId, onPartyClick, onCashflowChanged }: { contextOrderId: number; onPartyClick?: (party: { entityType: "customer" | "counterparty"; id: number }) => void; onCashflowChanged?: () => void }) => <div>台账订单详情 {contextOrderId}<button onClick={() => onPartyClick?.({ entityType: "customer", id: 7 })}>客户详情</button><button onClick={() => onPartyClick?.({ entityType: "counterparty", id: 8 })}>合作方详情</button><button onClick={() => void pendingCashflow.promise?.then(() => onCashflowChanged?.())}>提交资金明细</button></div> }));
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/proofChecks.api");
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(proofChecksApi.count).mockResolvedValue(0);
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOrderFormFields();
  vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary());
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.syncReminders).mockResolvedValue({ created: 0 });
  vi.mocked(notificationsApi.profitDetails).mockResolvedValue([]);
  vi.mocked(notificationsApi.markReadBatch).mockImplementation(async (ids) => ({ read_ids: ids, read_at: "2026-11-21T10:00:00", next_read_id: null }));
});

describe("工作台消息", () => {
  it("直达工作台只交接一次同端最新消息，不复用到翻页、重读或新会话", async () => {
    const previous = window.location.href;
    window.history.replaceState(null, "", "#/workbench");
    let current = true;
    try {
      prepareInboxEntry(true, () => current);
      await readInboxPage(true, "latest");
      expect(notificationsApi.list).toHaveBeenCalledTimes(1);
      expect(notificationsApi.list).toHaveBeenCalledWith({ limit: 3, category: "latest" });
      await readInboxPage(true, "latest");
      await readInboxPage(true, "latest", "next");
      expect(notificationsApi.list).toHaveBeenCalledTimes(3);
      prepareInboxEntry(false, () => current);
      await readInboxPage(true, "latest");
      current = false;
      await readInboxPage(false, "latest");
      expect(notificationsApi.list).toHaveBeenCalledTimes(6);
      expect(notificationsApi.list).toHaveBeenLastCalledWith({ limit: 10, category: "latest" });
    } finally {
      window.history.replaceState(null, "", previous);
    }
  });

  it("按界面文案配置显示消息标题和空状态", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({ items: [{ code: "BUSINESS_OVERVIEW_REMINDERS", options: [
      { value: "inbox_title", label: "待办消息" }, { value: "inbox_empty", label: "暂无待办" },
    ] }] } as never);
    await loadOptionSets();
    const view = renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("暂无待办")).toBeVisible();
    expect(screen.getByText("待办消息")).toBeVisible();
    expect(gameTypesApi.list).not.toHaveBeenCalled();
    view.unmount();
    clearOptionSetsCache();
  });

  it("手机切换消息分类保持滚动窗口，收起再展开恢复自适应", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
    const { container } = renderLight(<Notifications mobile />, { user: "admin" });
    const toggle = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    toggle("查看全部消息");
    fireEvent.click(await screen.findByRole("tab", { name: "售出消息" }));
    const height = () => container.querySelector<HTMLElement>(".notifications__scroll")?.style.getPropertyValue("--message-list-height");
    expect(height()).toBe("var(--message-list-limit)");
    toggle("收起消息");
    toggle("查看全部消息");
    expect(height()).toBe("");
  });

  it("手机库存提醒使用自适应弹窗，关闭后仍可查看原消息", async () => {
    const base = window.matchMedia("");
    vi.mocked(window.matchMedia).mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{
      id: 8, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "库存已超过七天",
      entity_type: "account", entity_id: "8", read_at: "2026-11-21",
    }], next_cursor: null });
    renderLight(<Notifications mobile />, { user: "admin" });
    const entry = await screen.findByRole("button", { name: /库存已超过七天/ });
    fireEvent.click(entry);
    const dialog = await screen.findByRole("dialog", { name: "库存提醒" });
    expect(dialog.closest(".ant-modal-wrap")).toHaveClass("h5-modal-sheet", "h5-sheet-adaptive");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(entry).toBeVisible();
  });

it("库存提醒在列表与详情显示游戏名称并保留未知编码", async () => {
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 1, value: "game_01", name: "王者荣耀", sort_order: 1, is_active: true, is_default: true }]);
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [
      { id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "订单 HS0039 · game_01 · 成本 1200.10 · 库存 KU_00089 已超过 7 天", entity_type: "account", entity_id: "9", read_at: "2026-11-21" },
      { id: 10, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "订单 HS0040 · game_unknown · 成本 1.00 · 库存 KU_00090 已超过 7 天", entity_type: "account", entity_id: "10", read_at: "2026-11-21" },
    ], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    const item = await screen.findByRole("button", { name: /订单 HS0039 · 王者荣耀/ });
    expect(screen.getByRole("button", { name: /订单 HS0040 · game_unknown/ })).toBeVisible();
    fireEvent.click(item);
    expect(await within(await screen.findByRole("dialog")).findByText(/订单 HS0039 · 王者荣耀/)).toBeVisible();
});
it("分润通知详情明确显示未配置公司比例", async () => {
    vi.mocked(reportsApi.commission).mockResolvedValue({ order_groups: [{
      order_id: 1, order_no: "HS1", profit_base: null, personnel_profit_base: null, allocation_unconfigured: true,
      orders: [{ user_id: 1, user_name: "何一", order_id: 1, order_no: "HS1", profit_base: null, rate: "20", allocation_unconfigured: true }],
    }], people: [], total: { order_count: 1, profit_base: "0" } });
    const selected = { id: 1, notification_type: "PROFIT_ALLOCATED", title: "分润", message: "订单 HS1", entity_type: "order", entity_id: "HS1", created_at: "2026-11-20T08:30:00", read_at: null };
    renderLight(<ProfitNotificationModal selected={selected} onClose={() => {}} />, { user: "admin" });
    expect(await screen.findByText("可见人员分润合计")).toBeInTheDocument();
    const label = screen.getByText("可见人员分润合计");
    expect(label.closest("tr")).toHaveTextContent("未配置");
});
it("利润变化后消息标明分润待调整", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, notification_type: "PROFIT_ALLOCATED", title: "分润", message: "订单 HS1 分润", entity_type: "order", entity_id: "HS1", created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null });
    vi.mocked(notificationsApi.profitDetails).mockResolvedValue([{ notification_id: 1, order_no: "HS1", sale_amount: "300", cost_amount: "100", allocatable_profit: "150", needs_adjustment: true }]);
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText(/分润待调整/)).toBeInTheDocument();
});

it("售出取消回库后历史分润消息不显示可分配金额", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, notification_type: "PROFIT_ALLOCATED", title: "分润", message: "订单 HS1 分润", entity_type: "order", entity_id: "HS1", created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null });
    vi.mocked(notificationsApi.profitDetails).mockResolvedValue([{ notification_id: 1, order_no: "HS1", sale_amount: "300", cost_amount: "100", allocatable_profit: null, allocation_block_reason: "订单售出完成后才能配置分润" }]);
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText(/订单售出完成后才能配置分润/)).toBeInTheDocument();
    expect(screen.queryByText(/未配置公司比例/)).not.toBeInTheDocument();
});

it("历史分润消息详情解释当前不能分润的原因", async () => {
    vi.mocked(reportsApi.commission).mockResolvedValue({ order_groups: [], people: [], total: { order_count: 0, profit_base: "0" } });
    const selected = { id: 1, notification_type: "PROFIT_ALLOCATED", title: "分润", message: "订单 HS1", entity_type: "order", entity_id: "HS1", created_at: "2026-11-20T08:30:00", read_at: null };
    renderLight(<ProfitNotificationModal selected={selected} summary={{ notification_id: 1, order_no: "HS1", sale_amount: "300", cost_amount: "100", allocatable_profit: null, allocation_block_reason: "订单售出完成后才能配置分润" }} onClose={() => {}} />, { user: "admin" });
    expect(await screen.findByText("订单售出完成后才能配置分润")).toBeVisible();
});

it("切换分类后旧分类的迟到消息不会混入当前列表", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(notificationsApi.list)
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValue({ items: [{ id: 2, title: "售出", message: "当前分类消息", entity_type: "other", entity_id: "2", read_at: null }], next_cursor: null });

    renderLight(<Notifications />, { user: "admin" });
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "latest" })));
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    expect(await screen.findByRole("button", { name: /当前分类消息/ })).toBeInTheDocument();

    await act(async () => { finishOld({ items: [{ id: 1, title: "旧消息", message: "旧分类消息", entity_type: "other", entity_id: "1", read_at: null }], next_cursor: null }); await oldRequest; });
    expect(screen.getByRole("button", { name: /当前分类消息/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /旧分类消息/ })).not.toBeInTheDocument();
  });

it("切换用户后旧用户的迟到消息不会混入当前列表", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.list>>>((resolve) => { finishOld = resolve; });
    vi.mocked(notificationsApi.list)
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValue({ items: [{ id: 2, title: "提醒", message: "新用户消息", entity_type: "other", entity_id: "2", read_at: null }], next_cursor: null });
    function UserSwitcher() {
      const { switchUser } = useSession();
      return <button onClick={() => switchUser("operator")}>切换用户</button>;
    }

    renderLight(<><UserSwitcher /><Notifications /></>, { user: "admin" });
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "切换用户" }));
    expect(await screen.findByRole("button", { name: /新用户消息/ })).toBeInTheDocument();

    await act(async () => { finishOld({ items: [{ id: 1, title: "提醒", message: "旧用户消息", entity_type: "other", entity_id: "1", read_at: null }], next_cursor: null }); await oldRequest; });
    expect(screen.getByRole("button", { name: /新用户消息/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /旧用户消息/ })).not.toBeInTheDocument();
  });

it("离开工作台时关闭已打开的消息弹窗", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, title: "提醒详情", message: "消息内容", entity_type: "other", entity_id: "1", read_at: "2026-11-21" }], next_cursor: null });
    const view = renderLight(<Notifications active />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /消息内容/ }));
    expect(await screen.findByText("提醒详情")).toBeInTheDocument();
    view.rerender(<Notifications active={false} />);
    await waitFor(() => expect(screen.queryByText("提醒详情")).not.toBeInTheDocument());
  });

it("首次读取消息不触发滚动定位，切换分类仍返回顶部", async () => {
    const view = renderLight(<Notifications active={false} />, { user: "admin" });
    const list = view.container.querySelector(".notifications__scroll")!;
    const move = vi.fn();
    Object.defineProperty(list, "scrollTop", { configurable: true, get: () => 0, set: move });
    view.rerender(<Notifications active />);
    await screen.findByText("暂无消息");
    expect(move).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "库存消息" }));
    await waitFor(() => expect(move).toHaveBeenCalledWith(0));
  });

it("消息分类展示最新、售出和库存", async () => {
    const view = renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("暂无消息");
    for (const label of ["最新消息", "售出消息", "库存消息", "合约消息"]) expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "sale" })));
    fireEvent.click(screen.getByRole("tab", { name: "库存消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "inventory" })));
    fireEvent.click(screen.getByRole("tab", { name: "合约消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "contract" })));
    fireEvent.click(screen.getByRole("tab", { name: "资金消息" }));
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ category: "funds" })));
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
    view.unmount();
    vi.mocked(notificationsApi.syncReminders).mockClear().mockRejectedValueOnce(new Error("网络不可用"));
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("提醒同步失败。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText("提醒同步失败。")).not.toBeInTheDocument());
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(2);
  });
it("合约提醒可查看并标记已读", async () => {
    vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => ({ items: category === "contract" ? [{ id: 12, notification_type: "INSTALLMENT_OVERDUE", title: "分期逾期提醒", message: "订单 HS12 · 合约 HS12-FQ · 第 1 期已逾期", entity_type: "installment_schedule", entity_id: "12", created_at: "2026-11-21T09:30:00", read_at: null }] : [], next_cursor: null }));
    let finish!: (value: Awaited<ReturnType<typeof notificationsApi.markReadBatch>>) => void;
    vi.mocked(notificationsApi.markReadBatch).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const navigate = vi.fn();
    renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
    fireEvent.click(screen.getByRole("tab", { name: "合约消息" }));
    const item = await screen.findByRole("button", { name: /订单 HS12/ });
    expect(within(item).getByText("未读")).toBeInTheDocument();
    expect(within(item).getByText("提醒生成时的记录，当前状态可能已变化")).toBeInTheDocument();
    fireEvent.click(item);
    expect(screen.getByRole("dialog", { name: "分期逾期提醒" })).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([12], "contract");
    fireEvent.click(screen.getByText("查看分期合约"));
    expect(navigate).toHaveBeenCalledWith("/business/collections?filters=all&search=HS12-FQ&exact_contract=1");
    expect(within(item).getByText("已读")).toBeInTheDocument();
    await act(async () => { finish({ read_ids: [12], read_at: "2026-11-21T10:00:00", next_read_id: null }); });
  });

it("消息分页有重叠时每条只显示一次，已读消息不会重新成为未读", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    const item = (id: number) => ({ id, notification_type: "OTHER", title: "提醒", message: `跟进通知 ${id}`, entity_type: "other", entity_id: String(id), created_at: "2026-11-21T09:30:00", read_at: null });
    vi.mocked(notificationsApi.list).mockImplementation(async ({ cursor }) => cursor
      ? { items: [item(3), item(2), item(1), item(1)], next_cursor: null }
      : { items: [item(3), item(2)], next_cursor: "page-2" });
    try {
      renderLight(<Notifications />, { user: "admin" });
      fireEvent.click(await screen.findByRole("button", { name: /跟进通知 3/ }));
      await waitFor(() => expect(notificationsApi.markReadBatch).toHaveBeenCalledTimes(1));
      const scroll = document.querySelector(".notifications__scroll")!;
      scroll.scrollTop = 400;
      fireEvent.scroll(scroll);
      await waitFor(() => expect(scroll).toHaveTextContent("跟进通知 1"));
      expect(scroll).not.toHaveTextContent("跟进通知 3");
      expect(within(scroll as HTMLElement).getAllByText("跟进通知 2")).toHaveLength(1);
      expect(within(scroll as HTMLElement).getAllByText("跟进通知 1")).toHaveLength(1);
    } finally {
      height.mockRestore();
      clientHeight.mockRestore();
    }
  });

it("未读消息逐页滚动加载且不自动标已读", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    const items = Array.from({ length: 11 }, (_, i) => ({ id: 11 - i, notification_type: "OTHER", title: "提醒", message: `通知 ${11 - i}`, entity_type: "other", entity_id: String(i), created_at: "2026-11-21T09:30:00", read_at: null }));
    vi.mocked(notificationsApi.list).mockImplementation(async (params) => ({ items: params.cursor ? items.slice(10) : items.slice(0, 10), next_cursor: params.cursor ? null : "page-2" }));
    renderLight(<WorkbenchPage />, { user: "admin" });
    await screen.findByRole("button", { name: /通知 11/ });
    expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    const scroll = document.querySelector(".notifications__scroll")!;
    scroll.scrollTop = 400;
    fireEvent.scroll(scroll);
    expect(await screen.findByRole("button", { name: /^通知 1\s*未读\s*通知时间/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
    expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ cursor: "page-2", category: "latest" }));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    height.mockRestore();
    clientHeight.mockRestore();
  });

it("消息分页缺少游标时保留已加载消息并允许重试", async () => {
    const item = (id: number) => ({ id, notification_type: "OTHER", title: "提醒", message: `通知 ${id}`, entity_type: "other", entity_id: String(id), created_at: "2026-11-21T09:30:00", read_at: null });
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "page-2" })
      .mockResolvedValueOnce({ items: [item(2)] } as never)
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 2/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).toBeNull();
  });

it("异常页重试后仍能显示同页有效消息并继续翻页", async () => {
    const item = (id: number) => ({ id, notification_type: "OTHER", title: "提醒", message: `通知 ${id}`, entity_type: "other", entity_id: String(id), created_at: "2026-11-21T09:30:00", read_at: null });
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "page-2" })
      .mockResolvedValueOnce({ items: [item(2), null], next_cursor: "page-3" } as never)
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: "page-3" })
      .mockResolvedValueOnce({ items: [item(3)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 2/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(await screen.findByRole("button", { name: /通知 3/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).toBeNull();
  });

it("消息分页游标循环时停止追加并允许重试", async () => {
    const item = (id: number) => ({ id, notification_type: "OTHER", title: "提醒", message: `通知 ${id}`, entity_type: "other", entity_id: String(id), created_at: "2026-11-21T09:30:00", read_at: null });
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(1)], next_cursor: "A" })
      .mockResolvedValueOnce({ items: [item(2)], next_cursor: "B" })
      .mockResolvedValueOnce({ items: [item(3)], next_cursor: "A" })
      .mockResolvedValue({ items: [item(4)], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("消息加载失败，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 1/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /通知 2/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /通知 3/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: /通知 4/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).not.toBeInTheDocument();
    vi.mocked(notificationsApi.list)
      .mockResolvedValueOnce({ items: [item(5)], next_cursor: "A" })
      .mockResolvedValueOnce({ items: [item(6)], next_cursor: null });
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    expect(await screen.findByRole("button", { name: /通知 6/ })).toBeVisible();
    expect(screen.queryByText("消息加载失败，请重试。")).not.toBeInTheDocument();
  });

it("点击分润通知只标记当前消息并展示详情", async () => {
    const items = [1, 2].map((id) => ({ id, notification_type: "PROFIT_ALLOCATED", title: "分润", message: `订单 HS${id} 分润`, entity_type: "order", entity_id: `HS${id}`, created_at: "2026-11-20T08:30:00", read_at: null }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items, next_cursor: null });
    vi.mocked(notificationsApi.profitDetails).mockImplementation(async (ids) => ids.map((id) => ({ notification_id: id, order_no: `HS${id}`, sale_amount: "300.00", cost_amount: "100.00", allocatable_profit: "150.00" })));
    vi.mocked(reportsApi.commission).mockResolvedValue({ order_groups: [{ order_id: 1, order_no: "HS1", inventory_date: "2026-11-10", outbound_date: "2026-11-20", profit_base: "300.00", personnel_profit_base: "180.00", orders: [{ user_id: 1, user_name: "何一", order_id: 1, order_no: "HS1", profit_base: "180.00", rate: "60.00" }, { user_id: null, user_name: "公司", order_id: 1, order_no: "HS1", profit_base: "120.00", rate: "40.00" }] }], people: [], total: { order_count: 1, profit_base: "300.00" } });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 7 }, orders: [] } as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    const button = await screen.findByRole("button", { name: /订单 HS1 分润/ });
    expect(within(button).getByText(/2026-11-20 08:30/)).toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByText("订单分润通知详情")).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([1], "latest");
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalledWith([2], "latest");
    expect(await screen.findByText("分润明细")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "分润比例" })).toBeInTheDocument();
    expect(screen.getByText("60.00%")).toBeInTheDocument();
    expect(reportsApi.commission).toHaveBeenCalledWith({ notification_id: 1 });
    expect(screen.getByText("出库日期")).toBeInTheDocument();
    expect(screen.getByText("售出金额")).toBeInTheDocument();
    expect(screen.getByText("成本")).toBeInTheDocument();
    expect(screen.getByText("可分配利润")).toBeInTheDocument();
    expect(screen.getByText("150.00")).toBeInTheDocument();
    expect(screen.getByText("可见人员分润合计")).toBeInTheDocument();
    expect(screen.getByText("何一")).toBeInTheDocument();
    expect(screen.queryByText("公司")).not.toBeInTheDocument();
    expect(screen.getAllByText("180.00")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "查看订单详情" }));
    expect(await screen.findByText("台账订单详情 1")).toBeInTheDocument();
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true, imagePreviews: true });
    fireEvent.click(screen.getByRole("button", { name: "客户详情" }));
    expect(navigate).toHaveBeenCalledWith("/customers?customer_id=7");
  });

it.each([
  [true, "未配置公司比例"],
  [false, "未配置分润规则"],
])("分润信息未配置时，通知显示原因且不猜测金额", async (ruleConfigured, expected) => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7", entity_type: "order", entity_id: "HS7", created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null });
    vi.mocked(notificationsApi.profitDetails).mockResolvedValue([{ notification_id: 7, order_no: "HS7", sale_amount: "200", cost_amount: "100", allocatable_profit: null, rule_configured: ruleConfigured }]);
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText(new RegExp(`待分配利润 ${expected}`))).toBeInTheDocument();
  });

it("消息不等待库存同步和金额摘要，并在摘要返回后更新", async () => {
    let finishSync!: (result: { created: number }) => void;
    let finishDetails!: (result: { notification_id: number; order_no: string; sale_amount: string; cost_amount: string; allocatable_profit: string }[]) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    vi.mocked(notificationsApi.profitDetails).mockImplementation(() => new Promise((resolve) => { finishDetails = resolve; }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7", entity_type: "order", entity_id: "HS7", created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByRole("button", { name: /订单 HS7/ })).toBeInTheDocument();
    await act(async () => { finishDetails([{ notification_id: 7, order_no: "HS7", sale_amount: "200", cost_amount: "100", allocatable_profit: "60" }]); finishSync({ created: 0 }); });
    expect(await screen.findByText(/成本 100.00.*售出 200.00/)).toBeInTheDocument();
  });

it("自动标记已读且无新消息时也刷新列表", async () => {
    let finishSync!: (result: { created: number; resolved: number }) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    const item = { id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "库存已超期", entity_type: "account", entity_id: "9", read_at: null };
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [item], next_cursor: null })
      .mockResolvedValue({ items: [{ ...item, read_at: "2026-12-14T09:00:00" }], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("未读")).toBeInTheDocument();
    await act(async () => { finishSync({ created: 0, resolved: 1 }); });
    expect(await screen.findByText("已读")).toBeInTheDocument();
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
  });

  it("部分回款只更新未读提醒金额时也刷新工作台", async () => {
    let finishSync!: (result: { created: number; updated: number }) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise(resolve => { finishSync = resolve; }));
    const notice = { id: 19, notification_type: "INSTALLMENT_MISSED", title: "承诺还款失约提醒",
      message: "合约 HS0011-FQ · 尚欠 100.00", entity_type: "installment_followup", entity_id: "19", read_at: null };
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [notice], next_cursor: null })
      .mockResolvedValue({ items: [{ ...notice, message: "合约 HS0011-FQ · 尚欠 60.00" }], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText(/尚欠 100.00/)).toBeVisible();
    await act(async () => { finishSync({ created: 0, updated: 1 }); });
    expect(await screen.findByText(/尚欠 60.00/)).toBeVisible();
    expect(screen.queryByText(/尚欠 100.00/)).toBeNull();
  });

  it("承诺补足只刷新已处理的失约提醒，其他未读消息保留", async () => {
    let finishSync!: (result: { created: number; resolved: number }) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise(resolve => { finishSync = resolve; }));
    const missed = { id: 19, notification_type: "INSTALLMENT_MISSED", title: "承诺还款失约提醒",
      message: "合约 HS0011-FQ · 尚欠 49.90", entity_type: "installment_followup", entity_id: "19", read_at: null };
    const other = { ...missed, id: 20, entity_id: "20", message: "合约 HS0012-FQ · 尚欠 100.00" };
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [missed, other], next_cursor: null })
      .mockResolvedValue({ items: [{ ...missed, read_at: "2026-12-14T09:00:00" }, other], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findAllByText("未读")).toHaveLength(2);
    await act(async () => { finishSync({ created: 0, resolved: 1 }); });
    expect(await screen.findByRole("button", { name: /HS0011-FQ/ })).toHaveTextContent("已读");
    expect(screen.getByRole("button", { name: /HS0012-FQ/ })).toHaveTextContent("未读");
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
  });

  it("库存同步新增提醒后更新列表", async () => {
    let finishSync!: (result: { created: number }) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [], next_cursor: null }).mockResolvedValue({ items: [{ id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "新库存提醒", entity_type: "account", entity_id: "9", read_at: null }], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("暂无消息")).toBeInTheDocument();
    await act(async () => { finishSync({ created: 1 }); });
    expect(await screen.findByRole("button", { name: /新库存提醒/ })).toBeInTheDocument();
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
  });

it("待分润操作结束后刷新期间新增的提醒", async () => {
    let finishSync!: (result: { created: number }) => void;
    let finishOpen!: () => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    const item = { id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7", entity_type: "order", entity_id: "HS7", read_at: null };
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [item], next_cursor: null })
      .mockResolvedValue({ items: [{ id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "新库存提醒", entity_type: "account", entity_id: "9", read_at: null }], next_cursor: null });
    const open = vi.fn(() => new Promise<void>((resolve) => { finishOpen = resolve; }));
    renderLight(<Notifications onPendingProfitNotificationsClick={open} />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /订单 HS7/ }));
    await act(async () => { finishSync({ created: 1 }); });
    expect(notificationsApi.list).toHaveBeenCalledTimes(1);
    await act(async () => { finishOpen(); });
    expect(await screen.findByRole("button", { name: /新库存提醒/ })).toBeInTheDocument();
  });

it("省流时待分润消息不预加载业务中心且仍能点击", async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, "connection");
    const load = vi.spyOn(pageLoaders, "business");
    try {
      Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
      const item = { id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7", entity_type: "order", entity_id: "HS7", read_at: null };
      vi.mocked(notificationsApi.list).mockResolvedValue({ items: [item], next_cursor: null });
      const open = vi.fn(async () => {});
      renderLight(<Notifications onPendingProfitNotificationsClick={open} />, { user: "admin" });
      const button = await screen.findByRole("button", { name: /订单 HS7/ });
      expect(load).not.toHaveBeenCalled();
      fireEvent.click(button);
      await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    } finally {
      load.mockRestore();
      if (previous) Object.defineProperty(navigator, "connection", previous);
      else Reflect.deleteProperty(navigator, "connection");
    }
  });

it("消息加载结束后刷新期间新增的提醒", async () => {
    let finishSync!: (result: { created: number }) => void;
    let finishList!: (result: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    vi.mocked(notificationsApi.list).mockImplementationOnce(() => new Promise((resolve) => { finishList = resolve; }))
      .mockResolvedValue({ items: [{ id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "新库存提醒", entity_type: "account", entity_id: "9", read_at: null }], next_cursor: null });
    renderLight(<Notifications />, { user: "admin" });
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledTimes(1));
    await act(async () => { finishSync({ created: 1 }); });
    expect(notificationsApi.list).toHaveBeenCalledTimes(1);
    await act(async () => { finishList({ items: [], next_cursor: null }); });
    expect(await screen.findByRole("button", { name: /新库存提醒/ })).toBeInTheDocument();
  });

it("旧订单资金保存完成后不重新加载当前订单", async () => {
    let finish!: () => void;
    pendingCashflow.promise = new Promise<void>((resolve) => { finish = resolve; });
    const changed = vi.fn();
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (orderId) => ({ account: { id: orderId }, orders: [] }) as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    const view = renderLight(<OrderDetailDialog orderId={1} onClose={() => {}} onChanged={changed} />, { user: "admin" });
    await screen.findByText("台账订单详情 1");
    fireEvent.click(screen.getByRole("button", { name: "提交资金明细" }));
    view.rerender(<OrderDetailDialog orderId={2} onClose={() => {}} onChanged={changed} />);
    await screen.findByText("台账订单详情 2");
    const calls = vi.mocked(ordersApi.executionDetail).mock.calls.length;
    await act(async () => { finish(); await pendingCashflow.promise; });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(calls);
    expect(screen.getByText("台账订单详情 2")).toBeInTheDocument();
    pendingCashflow.promise = null;
  });

it("当前订单资金保存完成后刷新详情和列表", async () => {
    let finish!: () => void;
    pendingCashflow.promise = new Promise<void>((resolve) => { finish = resolve; });
    const changed = vi.fn();
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1 }, orders: [] } as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderLight(<OrderDetailDialog orderId={1} onClose={() => {}} onChanged={changed} />, { user: "admin" });
    await screen.findByText("台账订单详情 1");
    fireEvent.click(screen.getByRole("button", { name: "提交资金明细" }));
    await act(async () => { finish(); await pendingCashflow.promise; });
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2));
    expect(changed).toHaveBeenCalledTimes(1);
    pendingCashflow.promise = null;
  });

it("订单详情失败可重试并可打开客户和合作方", async () => {
    const navigate = vi.fn();
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("网络不可用")).mockResolvedValueOnce({ account: { id: 7 }, orders: [] } as never);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    renderLight(<OrderDetailDialog orderId={1} onClose={() => {}} onPartyNavigate={navigate} />, { user: "admin" });
    expect(await screen.findByRole("alert")).toHaveTextContent("网络不可用");
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("台账订单详情 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "客户详情" }));
    fireEvent.click(screen.getByRole("button", { name: "合作方详情" }));
    expect(navigate).toHaveBeenCalledWith("/customers?customer_id=7");
    expect(navigate).toHaveBeenCalledWith("/customers?counterparty_id=8");
  });

it("分润详情连续重试只发一次请求", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 7, notification_type: "PROFIT_PENDING", title: "分润", message: "订单 HS7", entity_type: "order", entity_id: "HS7", created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null });
    let finish!: (value: Awaited<ReturnType<typeof notificationsApi.profitDetails>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof notificationsApi.profitDetails>>>((resolve) => { finish = resolve; });
    vi.mocked(notificationsApi.profitDetails).mockRejectedValueOnce(new Error("网络不可用")).mockReturnValue(pending);
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText("分润详情加载失败。")).toBeVisible();
    expect(screen.getByText("未读")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "重试分润详情" });
    act(() => { fireEvent.click(retry); fireEvent.click(retry); });
    expect(notificationsApi.profitDetails).toHaveBeenCalledTimes(2);
    expect(retry).toBeDisabled();
    await act(async () => { finish([{ notification_id: 7, order_no: "HS7", sale_amount: "200.00", cost_amount: "100.00", allocatable_profit: "60.00" }]); await pending; });
    expect(await screen.findByText(/待分配利润 60.00/)).toBeVisible();
    expect(screen.queryByText("分润详情加载失败。")).not.toBeInTheDocument();
    expect(screen.getByText(/成本 100.00.*售出 200.00.*待分配利润 60.00/)).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });

it("切换分类后旧重试完成不会解除新重试的防重", async () => {
    vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => {
      const id = category === "latest" ? 7 : 8;
      return { items: [{ id, notification_type: "PROFIT_PENDING", title: "分润", message: `订单 HS${id}`, entity_type: "order", entity_id: `HS${id}`, created_at: "2026-11-20T08:30:00", read_at: null }], next_cursor: null };
    });
    let finishOld!: (value: Awaited<ReturnType<typeof notificationsApi.profitDetails>>) => void;
    let finishNew!: (value: Awaited<ReturnType<typeof notificationsApi.profitDetails>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.profitDetails>>>((resolve) => { finishOld = resolve; });
    const newRequest = new Promise<Awaited<ReturnType<typeof notificationsApi.profitDetails>>>((resolve) => { finishNew = resolve; });
    vi.mocked(notificationsApi.profitDetails).mockRejectedValueOnce(new Error("旧分类失败")).mockReturnValueOnce(oldRequest)
      .mockRejectedValueOnce(new Error("新分类失败")).mockReturnValueOnce(newRequest);
    renderLight(<Notifications />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "重试分润详情" }));
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    fireEvent.click(await screen.findByRole("button", { name: "重试分润详情" }));
    const retry = screen.getByRole("button", { name: "重试分润详情" });
    await act(async () => { finishOld([]); await oldRequest; });
    expect(retry).toBeDisabled();
    await act(async () => { finishNew([{ notification_id: 8, order_no: "HS8", sale_amount: "200.00", cost_amount: "100.00", allocatable_profit: "60.00" }]); await newRequest; });
    expect(await screen.findByText(/待分配利润 60.00/)).toBeVisible();
    expect(screen.queryByText("分润详情加载失败。")).not.toBeInTheDocument();
  });


it("分润弹窗可重试且切换消息时不显示旧详情", async () => {
    const first = { id: 1, title: "分润", message: "订单 HS1", entity_type: "order", entity_id: "HS1" };
    const second = { ...first, id: 2, message: "订单 HS2", entity_id: "HS2" };
    const group = { order_id: 1, order_no: "HS1", inventory_date: "2026-11-10", outbound_date: "2026-11-20", profit_base: "300.00", personnel_profit_base: "300.00", orders: [{ user_id: 1, user_name: "人员一", order_id: 1, order_no: "HS1", profit_base: "300.00", rate: "100.00" }] };
    const report = { order_groups: [group], people: [], total: { order_count: 1, profit_base: "300.00" } };
    let finish!: (value: typeof report) => void;
    vi.mocked(reportsApi.commission).mockRejectedValueOnce(new Error("网络不可用")).mockResolvedValueOnce(report).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const view = renderLight(<ProfitNotificationModal selected={first} onClose={() => {}} />, { user: "admin" });
    expect(await screen.findByText("订单详情暂时无法查看。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("人员一")).toBeInTheDocument();
    view.rerender(<ProfitNotificationModal selected={second} onClose={() => {}} />);
    expect(screen.queryByText("人员一")).not.toBeInTheDocument();
    await act(async () => { finish({ ...report, order_groups: [{ ...group, order_id: 2, order_no: "HS2", orders: [{ ...group.orders[0], user_id: 2, user_name: "人员二", order_id: 2, order_no: "HS2" }] }] }); });
    expect(await screen.findByText("人员二")).toBeInTheDocument();
  });

it("连续点击消息均能打开且保持滚动位置", async () => {
    const items = [1, 2].map((id) => ({ id, notification_type: "PROFIT_PENDING", title: "分润", message: `订单 ${id}`, entity_type: "order", entity_id: `${id}`, created_at: "2026-11-20T08:30:00", read_at: null }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items, next_cursor: null });
    const pending: Record<number, () => void> = {};
    const open = vi.fn((id?: number) => new Promise<void>((resolve) => { if (id) pending[id] = resolve; }));
    renderLight(<Notifications onPendingProfitNotificationsClick={open} />, { user: "admin" });
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    const first = await screen.findByRole("button", { name: /订单 1/ });
    const second = screen.getByRole("button", { name: /订单 2/ });
    const scroll = document.querySelector(".notifications__scroll") as HTMLDivElement;
    scroll.scrollTop = 150;
    const listCalls = vi.mocked(notificationsApi.list).mock.calls.length;
    fireEvent.click(first);
    fireEvent.click(second);
    expect(open).toHaveBeenCalledWith(1);
    await waitFor(() => expect(open).toHaveBeenCalledWith(2));
    await act(async () => { pending[1](); pending[2](); });
    expect(scroll.scrollTop).toBe(150);
    expect(within(first).getByText("未读")).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    expect(notificationsApi.list).toHaveBeenCalledTimes(listCalls);
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

it("同一分类刷新保留原消息且不触发已读，返回后整体换成新消息", async () => {
  const interval = vi.spyOn(window, "setInterval");
  const item = { id: 1, title: "提醒", message: "刷新前消息", entity_type: "other", entity_id: "x", read_at: null };
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [item], next_cursor: null });
  try {
    renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("刷新前消息");
    let finish!: () => void;
    vi.mocked(notificationsApi.list).mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ items: [{ ...item, id: 2, message: "刷新后消息" }], next_cursor: null });
    }));
    const timers = interval.mock.calls.filter(args => args[1] === 5 * 60_000);
    const tick = timers[timers.length - 1][0];
    await act(async () => { tick(); });
    const saved = screen.getByRole("button", { name: /刷新前消息/ });
    expect(saved).toBeDisabled();
    fireEvent.click(saved);
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    expect(screen.getByLabelText("正在更新消息")).toBeInTheDocument();
    await act(async () => finish());
    expect(await screen.findByText("刷新后消息")).toBeInTheDocument();
    expect(screen.queryByText("刷新前消息")).toBeNull();
  } finally {
    interval.mockRestore();
  }
});

it("停留工作台时定时刷新，滚动查看期间不打断", async () => {
    const interval = vi.spyOn(window, "setInterval");
    renderLight(<Notifications />, { user: "admin" });
    await screen.findByText("暂无消息");
    const calls = () => interval.mock.calls.filter((args) => args[1] === 5 * 60_000);
    const run = async () => {
      const handlers = calls();
      const handler = handlers[handlers.length - 1]?.[0];
      expect(typeof handler).toBe("function");
      await act(async () => { (handler as () => void)(); });
    };
    const count = vi.mocked(notificationsApi.list).mock.calls.length;
    await run();
    await waitFor(() => expect(notificationsApi.list).toHaveBeenCalledTimes(count + 1));
    const scroll = document.querySelector(".notifications__scroll") as HTMLDivElement;
    scroll.scrollTop = 100;
    await run();
    expect(notificationsApi.list).toHaveBeenCalledTimes(count + 1);
    interval.mockRestore();
  });

it("标记已读失败时保留未读并可重试", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, title: "提醒", message: "测试消息", entity_type: "other", entity_id: "x", read_at: null }], next_cursor: null });
    let fail!: (reason: Error) => void;
    vi.mocked(notificationsApi.markReadBatch).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const feedback = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
    renderLight(<WorkbenchPage />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /测试消息/ }));
    const dialog = screen.getByRole("dialog", { name: "提醒" });
    expect(within(dialog).getByText("测试消息")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /测试消息/ })).not.toBeInTheDocument();
    await act(async () => { fail(new Error("网络不可用")); });
    expect(await screen.findByText("标记已读失败，请重试。")).toBeInTheDocument();
    expect(feedback).toHaveBeenCalledWith("未能保存已读状态，已恢复未读。");
    expect(within(screen.getByRole("button", { name: /测试消息/ })).getByText("未读")).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(notificationsApi.markReadBatch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("button", { name: /测试消息/ })).toBeNull());
    feedback.mockRestore();
  });

it("已读消息可再次打开而不重复标记", async () => {
    vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => ({ items: category === "latest" ? [] : [{ id: 2, title: "提醒", message: "已读新消息", entity_type: "other", entity_id: "y", created_at: "2026-11-21T08:00:00", read_at: "2026-11-21" }, { id: 8, title: "提醒", message: "已读旧消息", entity_type: "other", entity_id: "x", created_at: "2026-11-20T08:00:00", read_at: "2026-11-20" }], next_cursor: null }));
    renderLight(<WorkbenchPage />, { user: "admin" });
    await screen.findByText("暂无消息");
    expect(screen.queryByRole("button", { name: /已读新消息/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    const newer = await screen.findByRole("button", { name: /已读新消息/ });
    const older = screen.getByRole("button", { name: /已读旧消息/ });
    expect(newer.compareDocumentPosition(older) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(newer);
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });

it("点击分润待配置通知跳转到对应订单的分润配置入口", async () => {
    const onWorkbenchNavigate = vi.fn();
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary());
    vi.mocked(notificationsApi.pendingOrder).mockResolvedValue({ order_no: "TH0002", order_id: 43 });
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [
      { id: 2, title: "订单分润待配置", message: "订单 TH0002 待配置分润", notification_type: "PROFIT_PENDING", entity_type: "order", entity_id: "TH0002", created_at: "2026-11-21T09:30:00", read_at: null },
      { id: 3, title: "订单分润待配置", message: "订单 HS0001 待配置分润", notification_type: "PROFIT_PENDING", entity_type: "order", entity_id: "HS0001", read_at: "2026-11-20T10:00:00" },
    ], next_cursor: null });
    vi.mocked(notificationsApi.markReadBatch).mockResolvedValue({ read_ids: [2], read_at: "2026-11-21T10:00:00", next_read_id: null });
    vi.mocked(notificationsApi.profitDetails).mockResolvedValue([{ notification_id: 2, order_no: "TH0002", cost_amount: "100.00", sale_amount: "200.00", allocatable_profit: "60.00" }]);

    renderLight(<WorkbenchPage onWorkbenchNavigate={onWorkbenchNavigate} />, { user: "admin" });
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));

    const unread = await screen.findByRole("button", { name: /订单 TH0002 待配置分润/ });
    const read = await screen.findByRole("button", { name: /订单 HS0001 待配置分润/ });
    expect(unread.compareDocumentPosition(read) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(unread).getByText("未读")).toBeInTheDocument();
    expect(within(unread).getByText(/成本 100.00.*售出 200.00.*待分配利润 60.00/)).toBeInTheDocument();
    expect(within(unread).queryByText(/王者荣耀/)).not.toBeInTheDocument();
    expect(within(unread).getByText(/通知时间 2026-11-21 09:30/)).toBeInTheDocument();
    expect(within(read).getByText("已读")).toBeInTheDocument();
    fireEvent.click(unread);
    await waitFor(() => expect(onWorkbenchNavigate).toHaveBeenCalledWith("/business/ledger?allocation_order_id=43&notification_id=2&keyword=TH0002"));
    expect(notificationsApi.pendingOrder).toHaveBeenCalledWith(2);
    expect(ordersApi.listPage).not.toHaveBeenCalled();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });

it("离开工作台后迟到的待分润查询不再跳转", async () => {
    let finish!: (result: Awaited<ReturnType<typeof notificationsApi.pendingOrder>>) => void;
    vi.mocked(notificationsApi.pendingOrder).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 7, title: "待配置", message: "订单 HS7", notification_type: "PROFIT_PENDING", entity_type: "order", entity_id: "HS7", read_at: null }], next_cursor: null });
    const navigate = vi.fn();
    const view = renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /订单 HS7/ }));
    await waitFor(() => expect(notificationsApi.pendingOrder).toHaveBeenCalledWith(7));
    view.rerender(<WorkbenchPage onWorkbenchNavigate={navigate} active={false} />);
    await act(async () => { finish({ order_no: "HS0007", order_id: 7 }); });
    expect(navigate).not.toHaveBeenCalled();
  });

it("待配置通知订单不可见时提示且不跳转", async () => {
    const navigate = vi.fn();
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, title: "待配置", message: "订单 HS-MISSING", notification_type: "PROFIT_PENDING", entity_type: "order", entity_id: "HS-MISSING", read_at: null }], next_cursor: null });
    vi.mocked(notificationsApi.pendingOrder).mockResolvedValue({ order_no: "HS-MISSING", order_id: null });
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /订单 HS-MISSING/ }));
    await waitFor(() => expect(warning).toHaveBeenCalledWith("未找到订单 HS-MISSING"));
    expect(navigate).not.toHaveBeenCalled();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    expect(within(screen.getByRole("button", { name: /订单 HS-MISSING/ })).getByText("未读")).toBeInTheDocument();
  });


});

it("凭证异常为零时没有工作台提醒，有异常才显示数量及核对入口", async () => {
  const navigate = vi.fn();
  const view = renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
  vi.mocked(proofChecksApi.count).mockResolvedValueOnce(2);
  view.rerender(<Notifications key="new" onPartyNavigate={navigate} />);
  fireEvent.click(await screen.findByText("去核对"));
  expect(screen.getByText("2 笔支付凭证异常待核实")).toBeInTheDocument();
  expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=all");
});

it("缺少核实权限时工作台不查询凭证异常笔数", async () => {
  renderLight(<WorkbenchPage onWorkbenchNavigate={vi.fn()} />, { user: "viewer" });
  await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
  await act(async () => { await Promise.resolve(); });
  expect(proofChecksApi.count).not.toHaveBeenCalled();
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
});

it("凭证异常计数失败时不展示旧提醒，重新进入可恢复", async () => {
  const navigate = vi.fn();
  vi.mocked(proofChecksApi.count).mockResolvedValueOnce(2).mockRejectedValueOnce(new Error("不可用")).mockResolvedValueOnce(1);
  const view = renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  expect(await screen.findByText("2 笔支付凭证异常待核实")).toBeInTheDocument();
  view.rerender(<Notifications key="failed" onPartyNavigate={navigate} />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
  view.rerender(<Notifications key="retry" onPartyNavigate={navigate} />);
  expect(await screen.findByText("1 笔支付凭证异常待核实")).toBeInTheDocument();
});

it("首页凭证核实通知已读后保留，跳转仅定位对应流水", async () => {
  const navigate = vi.fn();
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{
    id: 75, notification_type: "PROOF_NOTIFY", title: "支付凭证待核实", message: "核实流水 SR00015",
    entity_type: "cashflow", entity_id: "SR00015", created_at: "2026-12-01T12:30:00", read_at: null,
  }], next_cursor: null });
  renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  fireEvent.click(await screen.findByText("核实流水 SR00015"));
  fireEvent.click(await screen.findByText("查看凭证核对"));
  expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=SR00015");
  expect(await screen.findByText("已读")).toBeInTheDocument();
});
