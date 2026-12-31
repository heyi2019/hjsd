import { pendingProfitNotice } from "./notificationFixtures";
import { pageLoaders } from "@/app/pageLoaders";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { Notifications } from "@/workbench/notifications/Notifications";
import { ProfitNotificationModal } from "@/workbench/notifications/ProfitNotificationModal";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { reportsApi } from "@/shared/api/reports.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";

describe("工作台消息", () => {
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
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [pendingProfitNotice("2026-11-20T08:30:00")], next_cursor: null });
    vi.mocked(notificationsApi.profitDetails).mockResolvedValue([{ notification_id: 7, order_no: "HS7", sale_amount: "200", cost_amount: "100", allocatable_profit: null, rule_configured: ruleConfigured }]);
    renderLight(<Notifications />, { user: "admin" });
    expect(await screen.findByText(new RegExp(`待分配利润 ${expected}`))).toBeInTheDocument();
  });

it("省流时待分润消息不预加载业务中心且仍能点击", async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, "connection");
    const load = vi.spyOn(pageLoaders, "business");
    try {
      Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
      const item = pendingProfitNotice();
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

it("分润详情连续重试只发一次请求", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [pendingProfitNotice("2026-11-20T08:30:00")], next_cursor: null });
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
