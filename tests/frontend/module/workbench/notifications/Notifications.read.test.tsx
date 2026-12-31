import { pendingProfitNotice } from "./notificationFixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { Notifications } from "@/workbench/notifications/Notifications";
import { notificationsApi } from "@/shared/api/notifications.api";
import { appMessage } from "@/shared/ui/appFeedback";

describe("工作台消息", () => {
it("合约提醒可查看并标记已读", async () => {
    vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => ({ items: category === "contract" ? [{ id: 12, notification_type: "INSTALLMENT_OVERDUE", title: "分期逾期提醒", message: "订单 HS12 · 合约 HS12-FQ · 第 1 期已逾期", entity_type: "installment_schedule", entity_id: "12", created_at: "2026-11-21T09:30:00", read_at: null }] : [], next_cursor: null }));
    let finish!: (value: Awaited<ReturnType<typeof notificationsApi.markReadBatch>>) => void;
    vi.mocked(notificationsApi.markReadBatch).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const navigate = vi.fn();
    renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
    fireEvent.click(screen.getByRole("tab", { name: "合约消息" }));
    const item = await screen.findByRole("button", { name: /订单 HS12/ });
    expect(within(item).getByText("未读")).toBeInTheDocument();
    expect(within(item).queryByText(/当前状态可能已变化/)).not.toBeInTheDocument();
    fireEvent.click(item);
    expect(screen.getByRole("dialog", { name: "分期逾期提醒" })).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([12], "contract");
    fireEvent.click(screen.getByText("查看分期合约"));
    expect(navigate).toHaveBeenCalledWith("/business/collections?filters=all&search=HS12-FQ&exact_contract=1");
    expect(within(item).getByText("已读")).toBeInTheDocument();
    await act(async () => { finish({ read_ids: [12], read_at: "2026-11-21T10:00:00", next_read_id: null }); });
  });

it("消息不等待库存同步和金额摘要，并在摘要返回后更新", async () => {
    let finishSync!: (result: { created: number }) => void;
    let finishDetails!: (result: { notification_id: number; order_no: string; sale_amount: string; cost_amount: string; allocatable_profit: string }[]) => void;
    vi.mocked(notificationsApi.syncReminders).mockImplementation(() => new Promise((resolve) => { finishSync = resolve; }));
    vi.mocked(notificationsApi.profitDetails).mockImplementation(() => new Promise((resolve) => { finishDetails = resolve; }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [pendingProfitNotice("2026-11-20T08:30:00")], next_cursor: null });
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
    const item = pendingProfitNotice();
    vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [item], next_cursor: null })
      .mockResolvedValue({ items: [{ id: 9, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "新库存提醒", entity_type: "account", entity_id: "9", read_at: null }], next_cursor: null });
    const open = vi.fn(() => new Promise<void>((resolve) => { finishOpen = resolve; }));
    renderLight(<Notifications onPendingProfitNotificationsClick={open} />, { user: "admin" });
    fireEvent.click(await screen.findByText("订单 HS7"));
    await act(async () => { finishSync({ created: 1 }); });
    expect(notificationsApi.list).toHaveBeenCalledTimes(1);
    await act(async () => { finishOpen(); });
    expect(await screen.findByRole("button", { name: /新库存提醒/ })).toBeInTheDocument();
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

it("标记已读失败时保留未读并可重试", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{ id: 1, title: "提醒", message: "测试消息", entity_type: "other", entity_id: "x", read_at: null }], next_cursor: null });
    let fail!: (reason: Error) => void;
    vi.mocked(notificationsApi.markReadBatch).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const feedback = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
    renderLight(<WorkbenchPage />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /测试消息/ }));
    const dialog = screen.getByRole("dialog", { name: "提醒" });
    expect(within(dialog).getByText("测试消息")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /测试消息/ })).toHaveTextContent("已读");
    await act(async () => { fail(new Error("网络不可用")); });
    expect(await screen.findByText("标记已读失败，请重试。")).toBeInTheDocument();
    expect(feedback).toHaveBeenCalledWith("未能保存已读状态，已恢复未读。");
    expect(within(screen.getByRole("button", { name: /测试消息/ })).getByText("未读")).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(notificationsApi.markReadBatch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: /测试消息/ })).toHaveTextContent("已读"));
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
});

it("批量删除直接提交所选消息，失败保留选择，重试后重载", async () => {
  const item = pendingProfitNotice("2026-11-20T08:30:00");
  vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [item], next_cursor: null })
    .mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.manage).mockRejectedValueOnce(new Error("保存失败")).mockResolvedValue({ ids: [7] });
  renderLight(<Notifications />, { user: "admin" });
  fireEvent.click(await screen.findByRole("button", { name: "批量" }));
  fireEvent.click(screen.getByLabelText("选择消息 7"));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByLabelText("选择消息 7")).toBeChecked();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  expect(await screen.findByText("暂无消息")).toBeInTheDocument();
  expect(notificationsApi.manage).toHaveBeenLastCalledWith("delete", [7]);
});

it("手机预览左滑操作取消置顶后按新状态展示，删除不弹确认", async () => {
  const item = pendingProfitNotice("2026-11-20T08:30:00");
  vi.mocked(notificationsApi.list).mockResolvedValueOnce({ items: [{ ...item, is_pinned: true }], next_cursor: null })
    .mockResolvedValueOnce({ items: [item], next_cursor: null }).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.manage).mockResolvedValue({ ids: [7] });
  renderLight(<Notifications mobile />, { user: "admin" });
  fireEvent.click(await screen.findByRole("button", { name: "取消置顶" }));
  await screen.findByRole("button", { name: "置顶" });
  expect(notificationsApi.manage).toHaveBeenCalledWith("unpin", [7]);
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  expect(await screen.findByText("暂无最新消息")).toBeInTheDocument();
  expect(notificationsApi.manage).toHaveBeenCalledWith("delete", [7]);
  expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
});
