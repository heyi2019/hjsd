import { pendingCashflow } from "./notificationFixtures";
import { PendingTasks } from "@/workbench/overview/PendingTasks";
import { TodoNotifications } from "@/workbench/notifications/TodoNotifications";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { Notifications } from "@/workbench/notifications/Notifications";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { notificationsApi } from "@/shared/api/notifications.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { gameTypesApi } from "@/shared/api/misc.api";

describe("工作台消息", () => {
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

it("待办按资金独立请求首屏并提供有权限的直接办理入口", async () => {
  const row = { id: 402, title: "提醒", message: "押金待退", notification_type: "DEPOSIT_OUTSTANDING",
    entity_type: "deposit", entity_id: "2", deposit_ledger: "BUSINESS" as const, read_at: null };
  vi.mocked(notificationsApi.list).mockImplementation(async ({ todo_group }) => ({
    items: todo_group === "funds" ? [row] : [], next_cursor: null,
  }));
  renderLight(<TodoNotifications counts={{ sale: 0, funds: 1, contract: 0 }} />, { user: "admin" });
  fireEvent.click(screen.getByRole("tab", { name: "资金 1" }));
  expect(await screen.findByRole("button", { name: "去退押金" })).toBeVisible();
  expect(notificationsApi.list).toHaveBeenLastCalledWith(expect.objectContaining({ category: "todo", todo_group: "funds" }));
});

it("待办移入待处理事项，独立查询并保留已读待办，完成后返回待办显示空态", async () => {
  const item = { id: 302, title: "提醒", message: "待退押金", notification_type: "DEPOSIT_OUTSTANDING",
    entity_type: "deposit", entity_id: "1", read_at: null };
  let finished = false;
  vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => ({
    items: category === "todo" ? (finished ? [] : [item, { ...item, id: 303, notification_type: "INVENTORY_AGING", message: "库存提醒" }]) : [{ ...item, message: "最近的通知" }], next_cursor: null,
  }));
  vi.mocked(notificationsApi.markReadBatch).mockResolvedValueOnce({ read_ids: [302], read_at: null, next_read_id: null });
  renderLight(<><Notifications /><PendingTasks todo={open => <TodoNotifications active={open} />} onInventory={vi.fn()} onContracts={vi.fn()} /></>, { user: "admin" });
  await screen.findByText("最近的通知");
  expect(screen.queryByRole("tab", { name: "待办" })).toBeNull();
  const toggle = screen.getByRole("button", { name: /我的待办/ });
  expect(screen.queryByText("待退押金")).toBeNull();
  fireEvent.click(toggle);
  const notice = await screen.findByText("待退押金");
  expect(screen.queryByText("库存提醒")).toBeNull();
  expect(within(screen.getByRole("region", { name: "我的待办" })).getByRole("tab", { name: "分润" })).toBeVisible();
  fireEvent.click(notice);
  expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([302], "todo");
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
  expect(await screen.findByRole("button", { name: /待退押金.*已读/ })).toBeVisible();
  finished = true;
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(await screen.findByText("当前待办已全部处理")).toBeVisible();
});
});
